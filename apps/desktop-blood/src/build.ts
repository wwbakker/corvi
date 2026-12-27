/**
 * Builds the mockup of Corvi in Blood, a native window (`app/`).
 *
 *   bun run app:blood                                # build it and open it
 *   bun run app:blood --screen settings --look raven # opened on a screen, in a theme
 *   bun run app:blood --drawn                        # with painted terminals, which run nothing
 *   bun apps/desktop-blood/src/build.ts              # only build it, in apps/desktop-blood/out
 *   bun apps/desktop-blood/src/build.ts --check      # its types and lints instead, which need no Clang
 *   bun apps/desktop-blood/src/build.ts --test       # those, and its tests, one of them against a real terminal host
 *   bun apps/desktop-blood/src/build.ts --shots <dir> [--look <theme>]
 *                                                    # a picture of every screen, without a window
 *
 * `@corvi/blood` finds or downloads the compiler. Clang has to be there, and on Linux a Vulkan driver and
 * the development files of Wayland, XCB, xkbcommon, FreeType, HarfBuzz and Fontconfig. The terminals run in a
 * terminal host of the window's own, so `bun run build:host` comes first.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal, runBlood } from "@corvi/blood/node/blood";
import { hostUnbuilt } from "@corvi/terminal-host/node/host-client";
import { withHost } from "./host.ts";
import { findWgpu, type Wgpu } from "./wgpu.ts";

const APP = fileURLToPath(new URL("../app", import.meta.url));
const OUT = fileURLToPath(new URL("../out", import.meta.url));
const PROGRAM = join(OUT, "corvi-blood");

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
  for (const verb of ["check", "lint"]) await runBlood([verb], { cwd: APP });
};

const test = async (): Promise<void> => {
  requireClang();
  await check();
  const unbuilt = hostUnbuilt();
  if (unbuilt === undefined)
    return withHost((socket) =>
      runBlood(["test"], { cwd: APP, env: { ...process.env, BLOOD_MOCKUP_HOST: socket } }),
    );
  console.error(`the test against a real terminal host is skipped: ${unbuilt}`);
  return runBlood(["test", "--skip-tag", "host"], { cwd: APP });
};

/** The files of the monospace font's other faces: Blood finds only the regular one by itself. */
const monospaceFaces = (): readonly string[] => {
  const faces = [
    ["--bold", "monospace:bold"],
    ["--italic", "monospace:italic"],
    ["--bold-italic", "monospace:bold:italic"],
  ] as const;
  const found = faces.map(
    ([flag, pattern]) =>
      [
        flag,
        spawnSync("fc-match", ["--format=%{file}", pattern], { encoding: "utf8" }).stdout ?? "",
      ] as const,
  );
  return found.every(([, file]) => file !== "") ? found.flat() : [];
};

/** Start the program and wait for it to end. */
const start = async (args: readonly string[], wgpu: Wgpu): Promise<void> => {
  const child = spawn(PROGRAM, args, { stdio: "inherit", env: { ...process.env, ...wgpu.env } });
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
    const unbuilt = hostUnbuilt();
    if (unbuilt !== undefined) throw new Refusal(`${unbuilt}, or add --drawn for painted terminals`);
    const wgpu = await build();
    return withHost((socket) => start([...rest, "--host", socket, ...monospaceFaces()], wgpu));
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
    failure instanceof Refusal ? `the Blood mockup cannot be built or shown: ${failure.message}` : failure,
  );
  process.exitCode = 1;
});
