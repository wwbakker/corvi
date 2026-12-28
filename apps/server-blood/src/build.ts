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
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal, runBlood } from "@corvi/blood/node/blood";

/** `apps/`, whose workspace has the window too. */
const WORKSPACE = fileURLToPath(new URL("../..", import.meta.url));
/** The window's reader of YAML, which this uses too. */
const CORE = fileURLToPath(new URL("../../desktop-blood/core", import.meta.url));
const OWN = [
  "api",
  ...[
    "base",
    "calls",
    "change-workflow",
    "changes",
    "command-line",
    "configuration",
    "devices",
    "event-log",
    "feedback",
    "files",
    "git",
    "harnesses",
    "hooks",
    "migrations",
    "orchestrator",
    "power",
    "projects",
    "questions",
    "remotes",
    "schedules",
    "scripts",
    "server",
    "settings",
    "speech",
    "subagents",
    "tailscale",
    "terminals",
    "tls",
    "trackers",
    "trials",
    "updates",
    "voice",
    "web",
  ].map((name) => `server-blood/${name}`),
];
/** Those with tests that need nothing but Blood. */
const TESTED = [
  "base",
  "calls",
  "change-workflow",
  "changes",
  "command-line",
  "configuration",
  "devices",
  "event-log",
  "feedback",
  "files",
  "git",
  "harnesses",
  "hooks",
  "migrations",
  "orchestrator",
  "power",
  "projects",
  "questions",
  "remotes",
  "schedules",
  "scripts",
  "settings",
  "subagents",
  "tailscale",
  "terminals",
  "trackers",
  "trials",
  "updates",
  "voice",
  "web",
].map((name) => `server-blood/${name}`);

/** What Corvi ships of configuration, which its program has in it. */
const SHIPPED = [
  "packages/scripts-and-prompts/builtins",
  "packages/agents/builtins",
  "packages/change-workflow/builtins/workflow-steps",
  "packages/change-workflow/builtins/workflow-templates",
];

/** Blood cannot take in a file by itself, so they are written as text in its code. */
const ship = async (): Promise<void> => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  // Each harness brings a profile of its own.
  const ofHarnesses = (await readdir(join(root, "integrations")))
    .map((name) => join("integrations", name, "harness/profiles"))
    .filter((folder) => existsSync(join(root, folder)));
  const files = (
    await Promise.all(
      [...SHIPPED, ...ofHarnesses].map(async (folder) =>
        Promise.all(
          (await readdir(join(root, folder))).map(async (name) => ({
            name,
            text: await readFile(join(root, folder, name), "utf8"),
          })),
        ),
      ),
    )
  )
    .flat()
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const rows = files.map(
    ({ name, text }) => `    (${JSON.stringify(name)}, ${JSON.stringify(text).replaceAll("$", "$$$$")})\n`,
  );
  const code =
    "/// What Corvi ships of configuration. Written by `build.ts` from the files themselves.\n" +
    "namespace corvi_configuration\n\n" +
    `pub const SHIPPED: [(str, str); ${files.length}] = [\n${rows.join("")}]\n`;
  const path = join(WORKSPACE, "server-blood/configuration/src/shipped.blood");
  if ((await readFile(path, "utf8").catch(() => "")) !== code) await writeFile(path, code);
};

/** Two that run at once in one workspace and store stop each other: the window, the checks and each program have
 * a store of their own. */
const blood = (args: readonly string[], quiet: boolean, slot = "server"): Promise<void> =>
  runBlood([...args, "--slot", slot], { cwd: WORKSPACE, quiet });

const prepare = async (): Promise<void> => {
  if (spawnSync("clang", ["--version"], { stdio: "ignore" }).status !== 0)
    throw new Refusal("Clang 16 or newer is missing");
  await ship();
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
