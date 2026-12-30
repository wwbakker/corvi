/**
 * Checks Corvi's server in Blood, which is being written here.
 *
 *   bun apps/server/src/build.ts --test             # its types, lints and tests
 *   bun apps/server/src/build.ts --program <main> <path>
 *                                                         # build one program, such as corvi_trials.serving.main
 *
 * `@corvi/blood` finds or downloads the compiler. Clang has to be there, and the development files of libcurl.
 */
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal } from "@corvi/blood/node/blood";
import { blood, buildProgram, prepare, WORKSPACE } from "./program.ts";

/** The window's reader of YAML, which this uses too. */
const CORE = fileURLToPath(new URL("../../window/core", import.meta.url));
const OWN = [
  "api",
  "api/phone",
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
    "insights",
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
  ].map((name) => `server/${name}`),
];
/** The packages of the server with tests that need nothing but Blood. */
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
  "insights",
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
  "subagents",
  "tailscale",
  "terminals",
  "trackers",
  "trials",
  "updates",
  "voice",
  "web",
].map((name) => `server/${name}`);

const test = async (): Promise<void> => {
  await prepare();
  for (const verb of ["check", "lint"])
    for (const name of [...OWN, relative(WORKSPACE, CORE)]) await blood([verb, name], false);
  await blood(["test", "api", ...TESTED], false);
  // As the programs run, with every use of memory watched. What a seed drives runs only in Blood's own way.
  await blood(["test", "api", ...TESTED, "--asan", "--skip-tag", "seeded"], false);
  // Without whisper.cpp, which only `bun run voice:setup` builds: these tests are about what surrounds it.
  await blood(["test", "server/speech", "--engine", "vm"], false);
};

const [mode, main, path] = process.argv.slice(2);
await (async (): Promise<void> => {
  if (mode === "--test") return test();
  if (mode === "--program" && main !== undefined && path !== undefined) return buildProgram(main, path);
  throw new Refusal("say --test, or --program <main> <path>");
})().catch((failure: unknown) => {
  console.error(
    failure instanceof Refusal ? `the server in Blood cannot be built: ${failure.message}` : failure,
  );
  process.exitCode = 1;
});
