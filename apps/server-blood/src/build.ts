/**
 * Checks Corvi's server in Blood, which is being written here.
 *
 *   bun apps/server-blood/src/build.ts --test             # its types, lints and tests
 *   bun apps/server-blood/src/build.ts --program <main> <path>
 *                                                         # build one program, such as corvi_trials.serving.main
 *
 * `@corvi/blood` finds or downloads the compiler. Clang has to be there, and the development files of libcurl.
 */
import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal, runBlood } from "@corvi/blood/node/blood";

/** `apps/`, whose workspace has the window too. */
const WORKSPACE = fileURLToPath(new URL("../..", import.meta.url));
/** The window's reader of YAML, which this uses too. */
const CORE = fileURLToPath(new URL("../../desktop-blood/core", import.meta.url));
const OWN = [
  "api",
  ...["base", "changes", "event-log", "git", "migrations", "server", "settings", "speech", "tls", "trials", "web"].map(
    (name) => `server-blood/${name}`,
  ),
];
/** Those with tests that need nothing but Blood. */
const TESTED = ["base", "changes", "event-log", "git", "migrations", "settings", "trials", "web"].map(
  (name) => `server-blood/${name}`,
);

/** Two that run at once in one workspace and store stop each other: the window, the checks and each program have
 * a store of their own. */
const blood = (args: readonly string[], quiet: boolean, slot = "server"): Promise<void> =>
  runBlood([...args, "--slot", slot], { cwd: WORKSPACE, quiet });

const prepare = async (): Promise<void> => {
  if (spawnSync("clang", ["--version"], { stdio: "ignore" }).status !== 0)
    throw new Refusal("Clang 16 or newer is missing");
  await runBlood(["pkg", "fetch"], { cwd: WORKSPACE, quiet: true });
};

const test = async (): Promise<void> => {
  await prepare();
  for (const verb of ["check", "lint"])
    for (const name of [...OWN, relative(WORKSPACE, CORE)]) await blood([verb, name], false);
  await blood(["test", ...TESTED], false);
  // As the programs run, with every use of memory watched. What a seed drives runs only in Blood's own way.
  await blood(["test", ...TESTED, "--asan", "--skip-tag", "seeded"], false);
  // Without whisper.cpp, which only `bun run voice:setup` builds: these tests are about what surrounds it.
  await blood(["test", "server-blood/speech", "--engine", "vm"], false);
};

const program = async (main: string, path: string): Promise<void> => {
  await prepare();
  await mkdir(dirname(resolve(path)), { recursive: true });
  await blood(["build", main, "-o", resolve(path)], true, main.replace(/\..*/, "").replaceAll("_", "-"));
};

const [mode, main, path] = process.argv.slice(2);
await (async (): Promise<void> => {
  if (mode === "--test") return test();
  if (mode === "--program" && main !== undefined && path !== undefined) return program(main, path);
  throw new Refusal("say --test, or --program <main> <path>");
})().catch((failure: unknown) => {
  console.error(
    failure instanceof Refusal ? `the server in Blood cannot be built: ${failure.message}` : failure,
  );
  process.exitCode = 1;
});
