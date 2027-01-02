/**
 * Builds the terminal host, whose code is in Blood (`host/`).
 *
 *   bun run build:host         # the program, in packages/terminal-host/out; at once when it is there
 *   bun run build:host --test  # its types and tests instead
 *
 * `@corvi/blood` finds or downloads the compiler. Clang has to be there.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { Refusal, runBlood } from "@corvi/blood/node/blood";
import { HOST_PACKAGE, hostBuildId, hostProgram } from "./host-identity.ts";

const CLANG =
  process.platform === "darwin"
    ? "Clang is missing: run `xcode-select --install`"
    : process.platform === "win32"
      ? "Clang 19 or newer is missing: install it with lld-link, the MSVC Build Tools and the Windows SDK"
      : "Clang 19 or newer is missing: install it with this system's package manager (its package is called `clang`)";

/** Run rather than looked for: macOS has a `clang` that only says to install the real one. */
const hasClang = (): boolean => spawnSync("clang", ["--version"], { stdio: "ignore" }).status === 0;

const blood = (args: readonly string[], quiet: boolean): Promise<void> =>
  runBlood(args, { cwd: HOST_PACKAGE, quiet });

/** What each run of the compiler here needs. */
const prepare = async (): Promise<void> => {
  if (!hasClang()) throw new Refusal(CLANG);
  await blood(["pkg", "fetch"], true);
};

/** Build the host of these sources, and remove those of others. A host that runs keeps its program: Windows does not delete
 * that, and a later build does. */
const build = async (): Promise<void> => {
  const id = hostBuildId();
  const program = hostProgram(id);
  if (existsSync(program)) return;
  await prepare();
  const [directory, all] = [dirname(program), dirname(dirname(program))];
  await mkdir(directory, { recursive: true });
  const fresh = `${program}.${process.pid}`;
  try {
    await blood(["build", "terminal_host.main.main", "-o", fresh], true);
    await rename(fresh, program);
  } finally {
    await rm(fresh, { force: true });
  }
  for (const other of await readdir(all))
    if (other !== id)
      await rm(join(all, other), { recursive: true, force: true }).catch((failure: unknown) => {
        if (process.platform !== "win32") throw failure;
      });
  console.error(`built the terminal host ${id}`);
};

const test = async (): Promise<void> => {
  await prepare();
  await blood(["check"], false);
  await blood(["test"], false);
  // Once more as the program runs, with every use of memory watched. What a seed drives runs only in Blood's own way.
  // Windows has no AddressSanitizer runtime in Blood's Clang setup.
  if (process.platform !== "win32") await blood(["test", "--asan", "--skip-tag", "seeded"], false);
};

await (process.argv.includes("--test") ? test() : build()).catch((failure: unknown) => {
  console.error(
    failure instanceof Refusal ? `the terminal host cannot be built: ${failure.message}` : failure,
  );
  process.exitCode = 1;
});
