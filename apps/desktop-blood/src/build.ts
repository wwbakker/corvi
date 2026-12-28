/**
 * Builds Corvi's window in Blood (`app/`).
 *
 *   bun run app:blood                                # build it and open it on the Corvi that runs here, or on a new one
 *   bun run app:blood --server http://127.0.0.1:43117 # on the Corvi that runs there
 *   bun run app:blood --drawn --screen settings --look raven
 *                                                    # over made-up data, on a screen and in a theme; no server
 *   bun apps/desktop-blood/src/build.ts              # only build it, in apps/desktop-blood/out
 *   bun apps/desktop-blood/src/build.ts --check      # its types and lints instead, which need no Clang
 *   bun apps/desktop-blood/src/build.ts --test       # those, and its tests, some of them against a real server
 *   bun apps/desktop-blood/src/build.ts --shots <dir> [--look <theme>]
 *                                                    # a picture of every screen, without a window
 *
 * `@corvi/blood` finds or downloads the compiler. Clang has to be there, and on Linux a Vulkan driver and
 * the development files of Wayland, XCB, xkbcommon, FreeType, HarfBuzz and Fontconfig. A server
 * needs `bun run build:host` first.
 */
import { spawn, spawnSync } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal, runBlood } from "@corvi/blood/node/blood";
import { ID, stateDir } from "@corvi/configuration/node";
import { hostUnbuilt } from "@corvi/terminal-host/node/host-client";
import { withInterfaceFont } from "./fonts.ts";
import { withCorvi, withSandbox } from "./server.ts";
import { findWgpu, type Wgpu } from "./wgpu.ts";

const APP = fileURLToPath(new URL("../app", import.meta.url));
/** The window's packages, seen from the app's. Left out, a command takes the server's packages
 * too, and those need libraries that the window does not. */
const OURS = "..";
const OUT = fileURLToPath(new URL("../out", import.meta.url));
const PROGRAM = join(OUT, "corvi-blood");
/** The symbols that the window draws in a terminal itself. */
const SYMBOLS = fileURLToPath(new URL("../fonts/CorviSymbols.ttf", import.meta.url));

const fetchPackages = (): Promise<void> => runBlood(["pkg", "fetch"], { cwd: APP, quiet: true });

const requireClang = (): void => {
  if (spawnSync("clang", ["--version"], { stdio: "ignore" }).status !== 0)
    throw new Refusal("Clang 19 or newer is missing: install it with this system's package manager");
};

const build = async (): Promise<Wgpu> => {
  requireClang();
  const wgpu = await findWgpu();
  await fetchPackages();
  await mkdir(OUT, { recursive: true });
  await runBlood(["build", "corvi_desktop.main", "-o", PROGRAM], {
    cwd: APP,
    quiet: true,
    inside: wgpu.inside,
  });
  return wgpu;
};

const check = async (): Promise<void> => {
  await fetchPackages();
  for (const verb of ["check", "lint"]) await runBlood([verb, OURS], { cwd: APP });
};

const test = async (): Promise<void> => {
  requireClang();
  await check();
  const unbuilt = hostUnbuilt();
  if (unbuilt === undefined)
    return withSandbox(({ url, change, pane }) =>
      runBlood(["test", OURS], {
        cwd: APP,
        env: {
          ...process.env,
          BLOOD_CORVI_URL: url,
          BLOOD_CORVI_CHANGE: change,
          BLOOD_CORVI_PANE: pane,
        },
      }),
    );
  console.error(`the tests against a real server are skipped: ${unbuilt}`);
  return runBlood(["test", OURS, "--skip-tag", "server"], { cwd: APP });
};

/** The files of the monospace font's other faces: Blood finds only the regular one by itself. */
const monospaceFaces = (env: NodeJS.ProcessEnv): readonly string[] => {
  const faces = [
    ["--bold", "monospace:bold"],
    ["--italic", "monospace:italic"],
    ["--bold-italic", "monospace:bold:italic"],
  ] as const;
  const found = faces.map(
    ([flag, pattern]) =>
      [
        flag,
        spawnSync("fc-match", ["--format=%{file}", pattern], { encoding: "utf8", env }).stdout ?? "",
      ] as const,
  );
  return found.every(([, file]) => file !== "") ? found.flat() : [];
};

/** A codicon, as pi's footer prints: a font that has it is a Nerd Font. */
const ICON = "ec19";

/** Says that the monospace font has the icons that programs print. Without them the window takes the server's. */
const iconsInFont = (env: NodeJS.ProcessEnv): readonly string[] => {
  const file = (pattern: string): string =>
    spawnSync("fc-match", ["--format=%{file}", pattern], { encoding: "utf8", env }).stdout ?? "";
  const own = file("monospace");
  return process.platform === "linux" && own !== "" && file(`monospace:charset=${ICON}`) === own
    ? ["--icons-in-font"]
    : [];
};

/** Where the window keeps its theme, sizes and layout for the next time it opens. */
const MEMORY = join(stateDir(), `${ID}-window`, "window.json");

/** The environment with the monospace font that was chosen: the window writes Fontconfig's file for it. */
const withFonts = async (): Promise<NodeJS.ProcessEnv> => {
  const file = join(dirname(MEMORY), "fonts.conf");
  const isThere = await access(file).then(
    () => true,
    () => false,
  );
  return isThere ? { ...process.env, FONTCONFIG_FILE: file } : process.env;
};

/** Start the program and wait for it to end. */
const start = async (
  args: readonly string[],
  wgpu: Wgpu,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> => {
  const child = spawn(PROGRAM, args, { stdio: "inherit", env: { ...env, ...wgpu.env } });
  let isEnding = false;
  const end = (): void => {
    isEnding = true;
    child.kill();
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, end);
  const code = await new Promise<number | null>((done, fail) => {
    child.once("error", fail);
    child.once("close", done);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.off(signal, end);
  if (code !== 0 && !isEnding) throw new Refusal(`the app ended with ${code}`);
};

const shots = async (directory: string, rest: readonly string[], wgpu: Wgpu): Promise<void> => {
  await mkdir(directory, { recursive: true });
  const listed = spawnSync(PROGRAM, ["--list"], { encoding: "utf8", env: { ...process.env, ...wgpu.env } });
  const screens = listed.stdout.split("\n").filter((name) => name !== "");
  if (screens.length === 0) throw new Refusal(`the app names no screens: ${listed.stderr}`);
  for (const screen of screens)
    await start(
      [...rest, "--screen", screen, "--headless-render", join(directory, `${screen}.png`), "--frames", "3"],
      wgpu,
    );
  console.error(`${screens.length} screens in ${directory}`);
};

const main = async ([mode, ...rest]: readonly string[]): Promise<void> => {
  if (mode === "--check") return check();
  if (mode === "--test") return test();
  if (mode === "--run") {
    if (rest.includes("--drawn")) {
      const others = rest.filter((flag) => flag !== "--drawn");
      return start(others, await build());
    }
    const wgpu = await build();
    const open = async (args: readonly string[], fonts: NodeJS.ProcessEnv): Promise<void> => {
      const env = await withInterfaceFont(fonts, OUT);
      return start([...args, "--symbols", SYMBOLS, ...monospaceFaces(env), ...iconsInFont(env)], wgpu, env);
    };
    // A server that was named is one to try things on: the window leaves nothing behind then.
    if (rest.includes("--server")) return open(rest, process.env);
    const env = await withFonts();
    return withCorvi((url) => open([...rest, "--server", url, "--memory", MEMORY], env));
  }
  const wgpu = await build();
  if (mode === "--shots") {
    const [directory, ...others] = rest;
    if (directory === undefined) throw new Refusal("--shots wants a directory");
    return shots(resolve(directory), others, wgpu);
  }
  if (mode !== undefined) throw new Refusal(`unknown flag ${mode}`);
};

await main(process.argv.slice(2)).catch((failure: unknown) => {
  console.error(
    failure instanceof Refusal ? `the Blood window cannot be built or shown: ${failure.message}` : failure,
  );
  process.exitCode = 1;
});
