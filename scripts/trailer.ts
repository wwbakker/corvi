/**
 * Makes Corvi's trailer, a film in Blood whose source is in `assets/trailer`:
 *
 *   bun run trailer                  checks every frame, renders `corvi.mp4`, checks that for flashes, and
 *                                    makes `corvi-small.mp4` from it
 *   bun run trailer --draft          renders it small and grainy, as `draft.mp4`: to judge how it moves
 *   bun run trailer --check          only checks every frame: what moves, can be read, and is on the screen
 *   bun run trailer --still 11.5     one frame, as `still-11.5.png`; more of them with commas
 *
 * All of it goes into the folder `out` of that one, which git ignores. The first time it gets what it needs there too:
 * Bloodshot, the studio that films are made with, and pictures of Corvi's window with made-up work in it. Those stay as
 * they are until the folder `shots` in it is removed.
 *
 * Linux only, with a graphics card that traces rays. What has to be installed is in the README beside the film.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { Refusal } from "@corvi/blood/node/blood";
import { downloadedWgpu } from "@corvi/window/node/wgpu";

/** Bloodshot is young and changes often, so the film is made with this commit of it. */
export const BLOODSHOT = {
  url: "https://github.com/anomalyco/bloodshot.git",
  commit: "d38ad2d78d4d852b6efe1e6a5ff682a4772ab0db",
} as const;

/** The name that Bloodshot knows the film by, and where it looks for it. */
const FILM = "corvi_trailer";
const STAGE = join("src", "examples", "studies", FILM);

const ROOT = resolve(import.meta.dir, "..");
const SOURCE = join(ROOT, "assets", "trailer");
const OUT = join(SOURCE, "out");

/** What to make. */
export type Wish =
  | { readonly kind: "film" }
  | { readonly kind: "draft" }
  | { readonly kind: "check" }
  | { readonly kind: "stills"; readonly seconds: readonly string[] };

/** What the command line asks for. */
export const wishOf = (args: readonly string[]): Wish => {
  const { values } = parseArgs({
    args: [...args],
    options: { draft: { type: "boolean" }, check: { type: "boolean" }, still: { type: "string" } },
  });
  const { draft = false, check = false, still } = values;
  if ([draft, check, still !== undefined].filter(Boolean).length > 1)
    throw new Refusal("--draft, --check and --still do not go together");
  if (still !== undefined) {
    const seconds = still.split(",").map((one) => one.trim());
    const wrong = seconds.find((one) => !/^\d+(\.\d+)?$/.test(one));
    if (wrong !== undefined)
      throw new Refusal(`--still takes seconds, as 11.5 or 11.5,20: "${wrong}" is not one`);
    return { kind: "stills", seconds };
  }
  return { kind: draft ? "draft" : check ? "check" : "film" };
};

/** What the program of the film is run with, once for each. Each writes one file, or none. */
export const runsOf = (
  wish: Wish,
  out: string,
): readonly { readonly args: readonly string[]; readonly file?: string }[] => {
  switch (wish.kind) {
    case "check":
      return [{ args: ["--lint"] }];
    case "stills":
      return wish.seconds.map((second) => {
        const file = join(out, `still-${second}.png`);
        return { args: ["--still", file, "--at", `${second}s`, "--match-render"], file };
      });
    case "draft": {
      const file = join(out, "draft.mp4");
      return [{ args: ["--render", file, "--layout-size", "--set", "rays=4"], file }];
    }
    case "film": {
      const file = join(out, "corvi.mp4");
      return [{ args: ["--render", file, "--backend", "ffmpeg", "--crf", "16"], file }];
    }
  }
};

/** What GitHub takes of a video on a free plan. */
export const GITHUB_BYTES = 10_000_000;
/** What the small film aims at: an encoder misses its aim by a few hundredths. */
const SMALL_BYTES = 9_500_000;
const SMALL_SOUND = 128_000;

/** How `ffmpeg` makes a film of so many seconds fit that, in two passes: the first only looks. Without its grain, which
 * costs more than all of the picture, and with more for what is dark, where the steps of a sky show. */
export const smallerRuns = (film: string, small: string, seconds: number): readonly (readonly string[])[] => {
  const picture = Math.floor((SMALL_BYTES * 8) / seconds - SMALL_SOUND);
  const pass = (number: 1 | 2, ...output: readonly string[]): readonly string[] => [
    ...["ffmpeg", "-v", "error", "-y", "-i", film, "-vf", "hqdn3d=3:2:6:4,scale=1280:-2:flags=lanczos"],
    ...["-c:v", "libx264", "-preset", "veryslow", "-aq-mode", "3"],
    ...["-pix_fmt", "yuv420p", "-b:v", `${picture}`],
    ...["-pass", `${number}`, "-passlogfile", `${small}.pass`],
    ...output,
  ];
  return [
    pass(1, "-an", "-f", "null", "-"),
    pass(2, "-c:a", "aac", "-b:a", `${SMALL_SOUND}`, "-movflags", "+faststart", small),
  ];
};

/** How long a film is, in seconds. */
const lengthOf = (film: string): number => {
  const asked = ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", film];
  const seconds = Number(spawnSync("ffprobe", asked, { encoding: "utf8" }).stdout);
  if (!(seconds > 0)) throw new Refusal(`ffprobe cannot tell how long ${film} is`);
  return seconds;
};

/** The names of the window's pictures that the film shows, as `window.blood` lists them. */
export const picturesOf = (source: string): readonly string[] => {
  const list = /const PICTURES: \[str; \d+\] = \[([^\]]*)\]/.exec(source)?.[1];
  const names = [...(list ?? "").matchAll(/"([^"]+)"/g)].map(([, name = ""]) => name);
  if (names.length === 0) throw new Refusal("window.blood names no pictures");
  return names;
};

const run = (
  what: string,
  command: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = {},
): void => {
  const [program = "", ...args] = command;
  const { status, error } = spawnSync(program, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  if (error !== undefined) throw new Refusal(`${what}: ${program} could not be started (${error.message})`);
  if (status !== 0) throw new Refusal(`${what} failed`);
};

/** Bloodshot at the commit the film is made with. */
const bloodshot = async (env: Readonly<Record<string, string>>): Promise<string> => {
  const directory = join(OUT, `bloodshot-${BLOODSHOT.commit.slice(0, 8)}`);
  if (existsSync(directory)) return directory;
  console.error("getting Bloodshot");
  // It gets its name when it is whole, so that one that was cut off is not taken for it.
  const part = `${directory}.part`;
  await rm(part, { recursive: true, force: true });
  await mkdir(part, { recursive: true });
  const git = (...args: readonly string[]): void => run("getting Bloodshot", ["git", ...args], part);
  git("init", "--quiet");
  git("fetch", "--quiet", "--depth", "1", BLOODSHOT.url, BLOODSHOT.commit);
  git("-c", "advice.detachedHead=false", "checkout", "--quiet", "FETCH_HEAD");
  run("setting Bloodshot up", ["./scripts/bloodshot", "setup", "--no-oidn"], part, env);
  await rename(part, directory);
  return directory;
};

/** Pictures of the window, at twice the size of the screen of the film, since it goes close to them. */
const pictures = async (): Promise<string> => {
  const directory = join(OUT, "shots");
  const names = picturesOf(await readFile(join(SOURCE, "window.blood"), "utf8"));
  const missing = names.filter((name) => !existsSync(join(directory, `${name}.png`)));
  if (missing.length > 0)
    run(
      "taking pictures of the window",
      ["bun", "apps/window/src/build.ts", "--shots", directory, ...missing, "--size", "1600x900"],
      ROOT,
    );
  return directory;
};

/** Put the film where Bloodshot looks for it. */
const stage = async (studio: string, shots: string): Promise<void> => {
  const target = join(studio, STAGE);
  await rm(target, { recursive: true, force: true });
  // Bloodshot is in `out` itself, and a folder is not copied into itself.
  for (const name of await readdir(SOURCE))
    if (name !== basename(OUT)) await cp(join(SOURCE, name), join(target, name), { recursive: true });
  await cp(join(ROOT, "assets", "icon.svg"), join(target, "icon.svg"));
  await cp(shots, join(target, "shots"), { recursive: true });
};

const make = async (wish: Wish): Promise<void> => {
  if (process.platform !== "linux") throw new Refusal("the trailer is only made on Linux");
  await mkdir(OUT, { recursive: true });
  const env = {
    WGPU_HOME: await downloadedWgpu(join(homedir(), ".cache", "corvi", "wgpu-native")),
    BLOOD_CACHE_DIR: join(OUT, "blood-cache"),
  };
  const studio = await bloodshot(env);
  await stage(studio, await pictures());
  run("building the film", ["./scripts/bloodshot", "build", FILM], studio, env);
  for (const { args, file } of runsOf(wish, OUT)) {
    run(wish.kind === "check" ? "the check" : "the render", [join("target", FILM), ...args], studio, env);
    if (file !== undefined) console.log(file);
    if (wish.kind !== "film" || file === undefined) continue;
    // What only the finished picture shows: flashes that hurt some people, and a fault in the sound.
    run(
      "the check of the finished film",
      ["./scripts/bloodshot", "qa", "--video", file, "--check-audio"],
      studio,
      env,
    );
    const small = join(OUT, "corvi-small.mp4");
    for (const command of smallerRuns(file, small, lengthOf(file))) run("making it smaller", command, OUT);
    for (const name of await readdir(OUT))
      if (name.startsWith(`${basename(small)}.pass`)) await rm(join(OUT, name));
    const { size } = await stat(small);
    if (size > GITHUB_BYTES) throw new Refusal(`${small} is ${size} bytes, and GitHub takes ${GITHUB_BYTES}`);
    console.log(small);
  }
};

if (import.meta.main) {
  try {
    await make(wishOf(process.argv.slice(2)));
  } catch (failure) {
    console.error(`trailer: ${failure instanceof Error ? failure.message : String(failure)}`);
    process.exit(1);
  }
}
