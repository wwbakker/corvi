/**
 * The test suite's runner: a run token, isolated roots, a cleanup trap, then `bun test`.
 *
 *   bun scripts/test-run.ts               # the unit files across workers, then the browser files one by one
 *   bun scripts/test-run.ts unit          # everything but the browser end-to-end files
 *   bun scripts/test-run.ts e2e           # the browser end-to-end files, one at a time
 *   bun scripts/test-run.ts e2e-terminal  # the browser files under tests/integration/e2e/terminal/
 *   bun scripts/test-run.ts e2e-rest      # every other browser end-to-end file
 *   bun scripts/test-run.ts --list <mode> # that mode's files, one per line, without running anything
 *   bun scripts/test-run.ts <mode> --affected[=<ref>]  # only the files the changes since <ref> need
 *   bun scripts/test-run.ts <mode> --shard=<i>/<n>     # the i-th of n parts of the mode's files
 *   bun scripts/test-run.ts <mode> --record-timings=<path>  # write the measured file durations to <path>
 *
 * Any further arguments go to `bun test` (`--retry=2`, a file filter, …). A positional argument
 * is a file filter: the mode's own list is dropped and `bun test` discovers the files the filter
 * names, because a list and a positional together run every listed file and drop the filter. Use
 * `-t <name>` (or `--test-name-pattern=<name>`) to filter test names within the mode's files:
 * those arguments keep the list. `--repeat=N` runs the mode N times without rebuilding and stops
 * at the first failure, so a flake can be hunted without a shell loop.
 *
 * `--affected` (also with `--list`) keeps the mode's files that the changes need: everything that
 * differs from the merge base with `<ref>` (default `origin/main`), committed or not. A changed
 * file selects its workspace and every workspace that imports it, directly or not (runtime edges
 * are not followed: scripts/graph.ts says why); a test file runs when its own
 * workspace is selected. The integration tests (`tests/integration`) declare every application and
 * integration, so they run whenever any of those, or anything they import, is. A changed file
 * outside every workspace — the lockfile, `scripts/`, CI — selects everything; prose (`docs/`, root `*.md`) selects nothing, and so does
 * a script under `scripts/` that no other file names (`standaloneScripts`). What was
 * selected, and why, goes to stderr. An empty selection exits 0 without running `bun test`.
 *
 * `--shard=<i>/<n>` (also with `--list`, after `--affected`) keeps the i-th of n parts of one
 * group's files, balanced by the durations in `scripts/timings.json` (or the file
 * `CORVI_TEST_TIMINGS` names), so CI can run a slow group as parallel jobs. An empty shard exits
 * 0. It is refused for `all` and `e2e`, which span groups.
 *
 * `--record-timings=<path>` writes the durations this run measured, and only those, to `<path>`
 * (Bun's `--update-timings` on a file of its own; the two passes of `all` add to it). CI records
 * them on main and keeps the merged result in its cache; scripts/timings.ts merges a recording
 * into `scripts/timings.json`, which a run without the flag only reads.
 *
 * `all` runs both passes whatever the first one did, and exits non-zero when either failed. The
 * run's last line is its result (`scripts/test-run.ts: passed`, or `FAILED (exit <code>)`), after
 * the cleanup's one line, so the end of the output is the answer.
 *
 * The result is also one line in `.test-run-result` at the repository root (git ignores it), for a
 * reader who has only a wrapped command's exit code: `<token> running` from the start, then
 * `<token> passed: unit 2781 passed, 3 skipped` or `<token> FAILED (exit 1): …`, each pass with its
 * counts. A run that stopped before its tests says `did not start (exit <code>)`, and one that was
 * interrupted `did not finish`. The counts are Bun's (`--reporter=junit`, beside its console output), and left out when
 * the caller names a reporter. Two runs at once in one checkout share the file; the token, which the
 * run prints first, says whose line it is. A runner that a run's own test starts in the same checkout
 * writes nothing: the line is the outer run's.
 *
 * It runs from the repository root only, and exits 2 anywhere else: discovery and git's answers are
 * relative to the current directory, so a subdirectory would select the wrong files. It does not
 * change directory itself, because the paths among its arguments are the caller's.
 *
 * A named mode whose group matched no test files exits 3 with a message on stderr; it never falls
 * through to `bun test` with an empty argument list, which would run the whole suite instead. A
 * Bun older than package.json's `engines.bun` exits 4 before anything runs. A checkout that is not
 * set up — no `node_modules`; when the Electron runtime test is selected, no Electron binary of
 * the installed package's version; or, when any browser file is selected, no Playwright Chromium —
 * exits 5 before the web build, naming `bun run setup`. A browser file only skips without Chromium,
 * and a run that skips them all reads like a pass in its summary. A Bun or Node other than
 * `.tool-versions` pins (the pair CI runs) is a warning on stderr, and the run goes on.
 *
 * The terminal group is a directory convention, not a semantic one: browser files that merely
 * drive terminal UI stay in the rest group.
 *
 * The token names everything the run makes — temp dirs, servers, hosts — so
 * scripts/clean-test.ts can end a crashed run's leftovers without ever touching a suite in
 * progress (its own documentation is the full story). Cleanup runs exactly once, whatever ends
 * the process: a normal exit, a failure, SIGINT or SIGTERM.
 *
 * Discovery and classification are pure functions shared with
 * tests/integration/scripts/test-run.test.ts, so the rule
 * has one home and the test pins the partition rather than restating it.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { env } from "@corvi/configuration/node";
import { PANE_VARIABLES, isolateGit, isolatedEnv } from "@corvi/test-support/isolation";
import { claimRunPidFile, testTempBase } from "@corvi/test-support/temp";
import { budget } from "@corvi/test-support/wait";
import {
  affectedBy,
  discoverWorkspaces,
  findLeftoverWorkspaceDirs,
  workspaceOf,
  type Affected,
  type Workspace,
} from "./graph.ts";

export type Mode = "all" | "unit" | "e2e" | "e2e-terminal" | "e2e-rest";
export type Group = "unit" | "e2e-terminal" | "e2e-rest";

/** The discovered files, grouped. `e2e` is the two browser groups in the order the runner runs
 * them (terminal then rest), so a mode list is also its run order. */
export interface Groups {
  readonly unit: readonly string[];
  readonly e2eTerminal: readonly string[];
  readonly e2eRest: readonly string[];
  readonly e2e: readonly string[];
}

const MODES: readonly Mode[] = ["all", "unit", "e2e", "e2e-terminal", "e2e-rest"];

/** The browser end-to-end files import a Playwright browser (or Playwright's Electron) at runtime, or a launch helper from
 * `tests/integration/helpers.ts` or `@corvi/test-support/browser` (a package's own page tests). The Playwright
 * test stays line-oriented because the shell `grep` this replaces was: a multi-line import (or a type-only one, whose braces name no browser) is not a browser file
 * by that signal. The helper import is matched inside its braces because the page tests list it
 * among several, and it covers `launchBrowser` too: a file that launches a browser itself must not
 * run in the parallel unit shard. */
const PLAYWRIGHT_IMPORT =
  /^[ \t]*import[ \t]+\{[^}]*(chromium|webkit|firefox|_electron)[^}]*\}[ \t]*from[ \t]*"playwright"/;
const LAUNCH_HELPER_IMPORT =
  /^[ \t]*import[ \t]+\{[^}]*\b(openBrowser|launchBrowser|browserAvailable)\b[^}]*\}[ \t]*from[ \t]*"(?:(?:\.\.?\/)+helpers\.ts|@corvi\/test-support\/browser)";/m;
/** A UI package's page tests set up through their package's page harness (`test/page/harness.ts`),
 * which launches the browser for them. */
const PAGE_HARNESS_IMPORT =
  /^[ \t]*import[ \t]+\{[^}]*\busePageHarness\b[^}]*\}[ \t]*from[ \t]*"(?:\.\.?\/)+page\/harness\.ts";/m;

export const importsBrowserAtRuntime = (source: string): boolean =>
  source.split("\n").some((line) => PLAYWRIGHT_IMPORT.test(line)) ||
  LAUNCH_HELPER_IMPORT.test(source) ||
  PAGE_HARNESS_IMPORT.test(source);

/** The terminal group is a directory, not a claim about what the test drives: the browser files
 * under `tests/integration/e2e/terminal/` and the terminal pane's own
 * (`packages/ui-terminal/test/`), which run a terminal host too. */
export const isTerminalGroup = (file: string): boolean =>
  /^(?:tests\/integration\/e2e\/terminal|packages\/ui-terminal\/test)\/.*\.test\.ts$/.test(file);

export const classify = (file: string, source: string): Group =>
  importsBrowserAtRuntime(source) ? (isTerminalGroup(file) ? "e2e-terminal" : "e2e-rest") : "unit";

/** Walk `**\/*.test.ts` under `root`, skipping every `node_modules` — the shell discovery this
 * replaces skipped only the root one; pruning them all is strictly safer. Return repo-relative
 * POSIX paths, sorted. Symlinked directories are not followed. */
const collectTestFiles = (dir: string, root: string, out: string[]): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") collectTestFiles(join(dir, entry.name), root, out);
    } else if (entry.name.endsWith(".test.ts")) {
      out.push(relative(root, join(dir, entry.name)).split(sep).join("/"));
    }
  }
};

export const discoverTestFiles = (root: string = process.cwd()): readonly string[] => {
  const files: string[] = [];
  collectTestFiles(root, root, files);
  return files.sort();
};

export const discoverGroups = (root: string = process.cwd()): Groups => {
  const unit: string[] = [];
  const e2eTerminal: string[] = [];
  const e2eRest: string[] = [];
  for (const file of discoverTestFiles(root)) {
    switch (classify(file, readFileSync(join(root, file), "utf8"))) {
      case "unit":
        unit.push(file);
        break;
      case "e2e-terminal":
        e2eTerminal.push(file);
        break;
      case "e2e-rest":
        e2eRest.push(file);
        break;
    }
  }
  return { unit, e2eTerminal, e2eRest, e2e: [...e2eTerminal, ...e2eRest] };
};

export const isMode = (value: string | undefined): value is Mode =>
  value !== undefined && (MODES as readonly string[]).includes(value);

/** What to say for a first word that is no mode: the usage, and the mode a usual other name for one
 * means (the browser tests are `e2e`). */
export const notAMode = (word: string): string =>
  word === "browser" || word === "page" || word === "playwright"
    ? `scripts/test-run.ts: "${word}" is not a mode; the browser tests are "e2e"\n${USAGE}`
    : USAGE;

export const filesForMode = (mode: Mode, groups: Groups): readonly string[] => {
  switch (mode) {
    case "all":
      return [...groups.unit, ...groups.e2e];
    case "unit":
      return groups.unit;
    case "e2e":
      return groups.e2e;
    case "e2e-terminal":
      return groups.e2eTerminal;
    case "e2e-rest":
      return groups.e2eRest;
  }
};

/** Keep the test files the affected set needs. A test file inside a workspace belongs to it. One
 * outside every workspace would exercise the assembled application, so it runs whenever any
 * workspace is affected; there are none now (the integration tests are a workspace of their own,
 * `tests/integration`), and the rule keeps a stray one from being skipped. */
export const selectAffected = (
  files: readonly string[],
  affected: Affected,
  workspaces: readonly Workspace[],
): readonly string[] => {
  if (affected.kind === "all") return files;
  if (affected.reasons.size === 0) return [];
  return files.filter((file) => {
    const workspace = workspaceOf(file, workspaces);
    return workspace === undefined || affected.reasons.has(workspace.name);
  });
};

/** The groups with only the selected files kept; `e2e` stays the two browser groups in run order. */
export const filterGroups = (groups: Groups, keep: (file: string) => boolean): Groups => {
  const e2eTerminal = groups.e2eTerminal.filter(keep);
  const e2eRest = groups.e2eRest.filter(keep);
  return { unit: groups.unit.filter(keep), e2eTerminal, e2eRest, e2e: [...e2eTerminal, ...e2eRest] };
};

/** `--affected` (against the merge base with `origin/main`) or `--affected=<ref>`; undefined when
 * the flag is absent. */
export const affectedBaseOf = (args: readonly string[]): { readonly ref: string | undefined } | undefined => {
  const flag = args.find((arg) => arg === "--affected" || arg.startsWith("--affected="));
  if (flag === undefined) return undefined;
  const ref = flag.slice("--affected=".length);
  return { ref: flag === "--affected" || ref === "" ? undefined : ref };
};

/** The arguments without the runner's own `--affected` flag: it is not Bun's. */
export const withoutAffected = (args: readonly string[]): readonly string[] =>
  args.filter((arg) => arg !== "--affected" && !arg.startsWith("--affected="));

const git = (args: readonly string[]): string => {
  // Unquoted paths: by default git escapes a non-ASCII name into a quoted octal string, which
  // would belong to no workspace and select everything.
  const result = Bun.spawnSync(["git", "-c", "core.quotePath=false", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
};

const lines = (text: string): string[] => text.split("\n").filter((line) => line.length > 0);

/** The files that differ from the merge base with `ref` (default `origin/main`): committed,
 * staged, unstaged, deleted and untracked alike. Renames count as a delete plus an add, so both
 * sides select their workspace. */
const changedFiles = (ref: string | undefined): readonly string[] => {
  const base = git(["merge-base", "HEAD", ref ?? "origin/main"]).trim();
  return [
    ...new Set([
      ...lines(git(["diff", "--name-only", "--no-renames", base])),
      ...lines(git(["ls-files", "--others", "--exclude-standard"])),
    ]),
  ].sort();
};

/** Whether any other file names this script: a tracked or untracked file outside the prose
 * (`docs/`, root `*.md`) that holds the script's base name. Deliberately loose — an import, a
 * spawned `bun scripts/<name>.ts`, a package.json script, a preload, a CI step and a mere mention
 * all count — because the answer "nothing" drops the script from the selection. */
const namedElsewhere = (script: string): boolean => {
  const name = script.slice(script.lastIndexOf("/") + 1).replace(/\.ts$/, "");
  const result = Bun.spawnSync(
    [
      "git",
      "-c",
      "core.quotePath=false",
      "grep",
      "--untracked",
      "-lF",
      "-e",
      name,
      "--",
      ".",
      ":(exclude)docs",
      ":(exclude,glob)*.md",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  // 1 is "no match"; anything else that is not 0 is a failure, which must not read as "nothing".
  if (result.exitCode !== 0 && result.exitCode !== 1) {
    throw new Error(`git grep ${name} failed: ${result.stderr.toString().trim()}`);
  }
  return lines(result.stdout.toString()).some((file) => file !== script);
};

/** The changed scripts nothing else names: a standalone tool under `scripts/` that no test, script,
 * manifest or workflow mentions can change no test's outcome, so it selects nothing instead of
 * everything (a change of one probe script once ran all 272 files). Everything else outside a
 * workspace still selects everything: `affectedBy` (scripts/graph.ts) says why. */
export const standaloneScripts = (
  changed: readonly string[],
  named: (script: string) => boolean,
): readonly string[] => changed.filter((file) => /^scripts\/.*\.ts$/.test(file) && !named(file));

/** Say on stderr what was selected and why, so a selection can be checked against the diff. */
const reportAffected = (affected: Affected, selected: number, total: number): void => {
  if (affected.kind === "all") {
    console.error(`affected: everything — ${affected.because} is outside every workspace`);
  } else if (affected.reasons.size === 0) {
    console.error("affected: nothing — no workspace changed");
  } else {
    console.error("affected workspaces:");
    for (const [name, reason] of [...affected.reasons].sort(([a], [b]) => a.localeCompare(b))) {
      console.error(`  ${name}: ${reason}`);
    }
  }
  console.error(`affected: ${selected} of ${total} test files`);
};

/** The groups an `--affected` run keeps, reported on stderr. */
const affectedGroups = (groups: Groups, mode: Mode, ref: string | undefined): Groups => {
  const workspaces = discoverWorkspaces();
  const changed = changedFiles(ref);
  const standalone = new Set(standaloneScripts(changed, namedElsewhere));
  for (const script of standalone) console.error(`affected: ${script} selects nothing — nothing names it`);
  const affected = affectedBy(
    changed.filter((file) => !standalone.has(file)),
    workspaces,
  );
  const all = filesForMode(mode, groups);
  const kept = new Set(selectAffected(all, affected, workspaces));
  reportAffected(affected, kept.size, all.length);
  return filterGroups(groups, (file) => kept.has(file));
};

/** Why this Bun cannot run the suite, or undefined when it can. `engines.bun` in package.json is
 * the oldest Bun the suite is known to pass on, and an older one fails tests for reasons of its own
 * (its `ws` and `node:http` shims), which would read as Corvi's failures. */
export const bunVersionProblem = (version: string, range: string | undefined): string | undefined =>
  range === undefined || Bun.semver.satisfies(version, range)
    ? undefined
    : `bun ${version} does not satisfy package.json engines.bun (${range}): run \`bun upgrade\``;

/** The test that runs the server on this checkout's Electron binary. */
export const ELECTRON_RUNTIME_TEST = "tests/integration/app/node-runtime.test.ts";

/** The tests that need this checkout's Electron binary: the server on Electron's Node, and a browser
 * tab's `<webview>` in the app's window. Each fails rather than skips without it (their own comments
 * say why), so the runner checks the binary only when one of them is selected. */
export const ELECTRON_TESTS: readonly string[] = [
  ELECTRON_RUNTIME_TEST,
  "tests/integration/e2e/desktopBrowserTabs.page.test.ts",
];

/** What the runner found of a checkout's setup. `electron` is absent when the run does not need
 * it; `browserFiles` counts the selected browser files, which need Chromium. */
export type SetupFacts = {
  readonly nodeModules: boolean;
  readonly electron?:
    | { readonly _tag: "NoPackage" }
    | { readonly _tag: "Package"; readonly binaryVersion?: string; readonly packageVersion?: string };
  readonly chromium: boolean;
  readonly browserFiles: number;
  /** Workspace folders a removed package left behind (`findLeftoverWorkspaceDirs`). */
  readonly leftovers?: readonly string[];
};

/** What stops a run before it starts: each a line, empty when the checkout can run it. A fresh
 * checkout or worktree has none of it; one command, `bun run setup`, provides all of it, so every
 * line points there. A missing Chromium stops the run too, though the browser files would only
 * skip without it: a run whose selected browser files all skip reports nothing failed, and that
 * reads like a pass. */
export const setupProblems = (facts: SetupFacts): readonly string[] => {
  if (!facts.nodeModules) return ["no node_modules: the dependencies are not installed"];
  const problems: string[] = [];
  const electron = facts.electron;
  if (electron?._tag === "NoPackage") {
    problems.push("the electron package is not installed");
  } else if (electron?._tag === "Package" && electron.binaryVersion === undefined) {
    problems.push(`the Electron binary is not downloaded (${ELECTRON_TESTS.join(" and ")} need it)`);
  } else if (electron?._tag === "Package" && electron.binaryVersion !== electron.packageVersion) {
    problems.push(
      `the Electron binary is ${electron.binaryVersion} but the electron package is ` +
        `${electron.packageVersion ?? "of unknown version"}`,
    );
  }
  if (!facts.chromium && facts.browserFiles > 0) {
    const files =
      facts.browserFiles === 1
        ? "1 selected browser test file needs it"
        : `${facts.browserFiles} selected browser test files need it`;
    problems.push(`Playwright's Chromium is not installed (${files})`);
  }
  // Checks that walk the workspaces (lint coverage, boundaries) trip over these with a message
  // that does not say why; git ignores them, so nothing else ever does.
  for (const dir of facts.leftovers ?? [])
    problems.push(`${dir} is left over from a removed package (only its node_modules): remove it`);
  return problems;
};

/** What to do about `setupProblems`: `bun run setup` provides what is missing, but removes no
 * leftover folder, so a run refused for those alone says to remove them. */
export const setupHint = (facts: SetupFacts): string => {
  const leftovers = facts.leftovers?.length ?? 0;
  const rest = setupProblems({ ...facts, leftovers: [] }).length;
  if (rest === 0) return "remove the leftover folders, then run the tests again";
  return leftovers === 0
    ? "run `bun run setup` (scripts/setup.ts), then run the tests again"
    : "remove the leftover folders and run `bun run setup` (scripts/setup.ts), then run the tests again";
};

/** Read the setup facts off this checkout. The workspace and Playwright modules are imported here,
 * not at the top: this only runs once `node_modules` is known to be there. */
const readSetupFacts = async (files: readonly string[], groups: Groups): Promise<SetupFacts> => {
  const browser = new Set(groups.e2e);
  const browserFiles = files.filter((file) => browser.has(file)).length;
  if (!existsSync("node_modules")) return { nodeModules: false, chromium: false, browserFiles };
  const electron = files.some((file) => ELECTRON_TESTS.includes(file))
    ? await import("@corvi/desktop/binary").then(
        ({ installedElectron, electronBinaryVersion, electronPackageVersion }): SetupFacts["electron"] => {
          const found = installedElectron();
          if (found === undefined) return { _tag: "NoPackage" };
          const binaryVersion = existsSync(found.binary) ? electronBinaryVersion(found) : undefined;
          const packageVersion = electronPackageVersion(found);
          return {
            _tag: "Package",
            ...(binaryVersion === undefined ? {} : { binaryVersion }),
            ...(packageVersion === undefined ? {} : { packageVersion }),
          };
        },
      )
    : undefined;
  const chromium =
    browserFiles === 0 ||
    (await import("@corvi/test-support/browser").then(({ browserAvailable }) => browserAvailable()));
  const leftovers = findLeftoverWorkspaceDirs();
  return {
    nodeModules: true,
    ...(electron === undefined ? {} : { electron }),
    chromium,
    browserFiles,
    ...(leftovers.length === 0 ? {} : { leftovers }),
  };
};

/** Why the suite cannot run from `dir`, or undefined when it can: the repository root is the
 * directory whose `package.json` declares the workspaces. Judged by what is there rather than by
 * where this script is, so the runner also works on a fixture repository. */
const rootProblem = (dir: string): string | undefined => {
  const path = join(dir, "package.json");
  const manifest = existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as { workspaces?: unknown })
    : undefined;
  return manifest?.workspaces === undefined
    ? `${dir} is not the repository root; run it from ${dirname(import.meta.dir)}`
    : undefined;
};

const requiredBun = (): string | undefined =>
  (JSON.parse(readFileSync("package.json", "utf8")) as { engines?: { bun?: string } }).engines?.bun;

/** The exact Bun and Node the suite is verified in, as `.tool-versions` pins them. CI installs
 * these from the same file (setup-bun's `bun-version-file`, setup-node's `node-version-file`), and
 * mise or asdf switch a development checkout to them. A tool the file does not name is undefined;
 * `nodejs` (asdf's name) and `node` (mise's) both name Node. A line with trailing whitespace is not
 * read, so the toolchain test fails on it: setup-node cannot read such a `nodejs` line, and the
 * file keeps one strict format for both tools. */
export interface Toolchain {
  readonly bun: string | undefined;
  readonly node: string | undefined;
}

export const pinnedToolchain = (toolVersions: string): Toolchain => ({
  bun: toolVersions.match(/^bun[ \t]+(\S+)$/m)?.[1],
  node: toolVersions.match(/^node(?:js)?[ \t]+v?(\S+)$/m)?.[1],
});

/** One line naming each tool that runs at another version than `.tool-versions` pins, or undefined
 * when they agree. A warning, not a refusal: the suite may well pass, but a failure seen only here
 * or only in CI is the toolchain's before it is the code's. A version that could not be read (no
 * file, `node` not on PATH) is not drift. */
export const toolchainDrift = (pinned: Toolchain, running: Toolchain): string | undefined => {
  const drifted = (["bun", "node"] as const).flatMap((tool) => {
    const want = pinned[tool];
    const have = running[tool];
    return want !== undefined && have !== undefined && want !== have
      ? [`${tool} ${have} (pinned ${want})`]
      : [];
  });
  return drifted.length === 0
    ? undefined
    : `running ${drifted.join(", ")}: .tool-versions is the pair CI runs; mise or asdf switch to it`;
};

const readPinnedToolchain = (): Toolchain => {
  try {
    return pinnedToolchain(readFileSync(".tool-versions", "utf8"));
  } catch {
    return { bun: undefined, node: undefined };
  }
};

const runningNode = (): string | undefined => {
  try {
    const result = Bun.spawnSync(["node", "--version"], { stdout: "pipe", stderr: "ignore" });
    return result.exitCode === 0 ? result.stdout.toString().trim().replace(/^v/, "") : undefined;
  } catch {
    return undefined;
  }
};

/** Flags whose value is the next argument, so that value is not read as a file filter. Bun's own
 * help is the list's source: a flag not named here takes its value as `--flag=value`, which is
 * one argument and needs no entry. */
const VALUE_FLAGS: ReadonlySet<string> = new Set([
  "-t",
  "--test-name-pattern",
  "--timeout",
  "--retry",
  "--max-concurrency",
  "--seed",
  "--reporter",
  "--preload",
  "--tsconfig",
  "--config",
  "-c",
  "--coverage-reporter",
  "--coverage-threshold",
]);

/** How many times to run the mode. One when the flag is absent; undefined when it is malformed,
 * which the caller reports before anything runs. */
export const repeatOf = (args: readonly string[]): number | undefined => {
  const flag = args.find((arg) => arg.startsWith("--repeat="));
  if (flag === undefined) return 1;
  const count = Number(flag.slice("--repeat=".length));
  return Number.isInteger(count) && count > 0 ? count : undefined;
};

/** The arguments a repeated run passes to `bun test`: the runner's own flag is not Bun's. */
export const withoutRepeat = (args: readonly string[]): readonly string[] =>
  args.filter((arg) => !arg.startsWith("--repeat="));

/** Which part of the mode's files this run takes: `--shard=<index>/<count>`, 1-based. The whole
 * set when the flag is absent; undefined when it is malformed, which the caller reports. */
export const shardOf = (
  args: readonly string[],
): { readonly index: number; readonly count: number } | undefined => {
  const flag = args.find((arg) => arg === "--shard" || arg.startsWith("--shard="));
  if (flag === undefined) return { index: 1, count: 1 };
  // Only the `=` form: a bare `--shard 1/2` would leave its value to read as a file filter.
  if (flag === "--shard") return undefined;
  const match = /^(\d+)\/(\d+)$/.exec(flag.slice("--shard=".length));
  if (match === null) return undefined;
  const index = Number(match[1]);
  const count = Number(match[2]);
  return count >= 1 && index >= 1 && index <= count ? { index, count } : undefined;
};

/** The arguments without the runner's own `--shard` flag: it is not Bun's. */
export const withoutShard = (args: readonly string[]): readonly string[] =>
  args.filter((arg) => arg !== "--shard" && !arg.startsWith("--shard="));

/** The files of one shard, balanced by how long each took last time (`durations`, in ms): the
 * longest file first onto the shard with the least time so far, ties to the lower shard. A file
 * with no recorded time counts as the median of those that have one. The split depends only on
 * the files and the durations, so `--list` and the run agree, and every file lands in exactly one
 * shard. The shard keeps the input's order. */
export const shardFiles = (
  files: readonly string[],
  shard: { readonly index: number; readonly count: number },
  durations: Readonly<Record<string, number>>,
): readonly string[] => {
  if (shard.count === 1) return files;
  // Only a positive, finite time is a time: anything else in the file counts as unknown.
  const recorded = (file: string): number | undefined => {
    const ms = durations[file];
    return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : undefined;
  };
  const known = files
    .map(recorded)
    .filter((ms): ms is number => ms !== undefined)
    .sort((a, b) => a - b);
  const median = known[Math.floor(known.length / 2)] ?? 1;
  const weighed = files
    .map((file) => ({ file, ms: recorded(file) ?? median }))
    .sort((a, b) => b.ms - a.ms || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const totals = Array.from({ length: shard.count }, () => ({ ms: 0, files: 0 }));
  const owner = new Map<string, number>();
  for (const { file, ms } of weighed) {
    // The lightest shard by time, then by file count: equal times still spread the files.
    let lightest = 0;
    totals.forEach((total, index) => {
      const best = totals[lightest] ?? total;
      if (total.ms < best.ms || (total.ms === best.ms && total.files < best.files)) lightest = index;
    });
    const total = totals[lightest] ?? { ms: 0, files: 0 };
    totals[lightest] = { ms: total.ms + ms, files: total.files + 1 };
    owner.set(file, lightest + 1);
  }
  return files.filter((file) => owner.get(file) === shard.index);
};

/** The last recorded duration of each file, from `CORVI_TEST_TIMINGS` (CI points it at its cached
 * copy, which a pull request must not write over `scripts/timings.json`: a changed file there would
 * make `--affected` select everything) or else `scripts/timings.json`; empty when it is missing or
 * unreadable, which only unbalances the shards. */
const recordedDurations = (): Readonly<Record<string, number>> => {
  try {
    const parsed = JSON.parse(
      readFileSync(process.env.CORVI_TEST_TIMINGS || "scripts/timings.json", "utf8"),
    ) as {
      files?: Record<string, number>;
    };
    return parsed.files ?? {};
  } catch {
    return {};
  }
};

/** Where `--record-timings=<path>` asks this run's measured durations to go: `{ path: undefined }`
 * when the flag is absent, undefined when it is malformed (no `=` or an empty path), which the
 * caller reports. */
export const recordTimingsOf = (
  args: readonly string[],
): { readonly path: string | undefined } | undefined => {
  const flag = args.find((arg) => arg === "--record-timings" || arg.startsWith("--record-timings="));
  if (flag === undefined) return { path: undefined };
  const path = flag.slice("--record-timings=".length);
  return flag === "--record-timings" || path === "" ? undefined : { path };
};

/** The arguments without the runner's own `--record-timings` flag: it is not Bun's. */
export const withoutRecordTimings = (args: readonly string[]): readonly string[] =>
  args.filter((arg) => arg !== "--record-timings" && !arg.startsWith("--record-timings="));

/** Bun's timings flags for a run: read `scripts/timings.json` (the parallel pass starts the
 * slowest files first), or, when recording, read and write `path` alone, so it holds only what
 * was measured rather than a copy of the committed file. */
export const timingsArgs = (record: string | undefined): readonly string[] =>
  record === undefined ? ["--timings=scripts/timings.json"] : [`--timings=${record}`, "--update-timings"];

/** Why `--shard` cannot be used as given, or undefined when it can: malformed, or on a mode that
 * spans groups (`all`, `e2e`), whose files run as more than one `bun test`. */
export const shardProblem = (args: readonly string[], mode: Mode): string | undefined => {
  const shard = shardOf(args);
  if (shard === undefined) return "--shard must be --shard=<index>/<count> with 1 <= index <= count";
  if (shard.count > 1 && (mode === "all" || mode === "e2e")) {
    return `--shard splits one group's files; ${mode} spans groups (use e2e-terminal or e2e-rest)`;
  }
  return undefined;
};

/** The groups with only the shard's files of `mode` kept. */
const shardGroups = (
  groups: Groups,
  mode: Mode,
  shard: { readonly index: number; readonly count: number },
): Groups => {
  if (shard.count === 1) return groups;
  const kept = new Set(shardFiles(filesForMode(mode, groups), shard, recordedDurations()));
  return filterGroups(groups, (file) => kept.has(file));
};

/** The positional arguments that name test files, ignoring flags and the values they take. */
export const fileFiltersOf = (args: readonly string[]): readonly string[] => {
  const filters: string[] = [];
  let valueNext = false;
  for (const arg of args) {
    if (valueNext) {
      valueNext = false;
      continue;
    }
    if (arg.startsWith("-")) {
      valueNext = !arg.includes("=") && VALUE_FLAGS.has(arg);
      continue;
    }
    filters.push(arg);
  }
  return filters;
};

/** Where the server reads the web bundle from, as `apps/server/src/app-root/pages.ts` does. */
const pageDir = (): string => process.env[env("WEB_DIST")] ?? join(process.cwd(), "apps/web/dist");

/** Whether a run builds the web bundle first. A browser test drives the page, so it needs the
 * bundle of the sources as they are; a unit test that starts the server only needs a page to serve
 * (the app's HTML for a route), so an existing bundle does — and a run of one server or package file
 * no longer pays for a build. */
export const webBuildNeeded = (files: readonly string[], groups: Groups, built: boolean): boolean =>
  !built || files.some((file) => groups.e2e.includes(file));

/** One `bun test` invocation of a run: the files it runs, whether `bun test` is handed them as a
 * list or finds them itself, and whether it runs them across workers. */
export interface Pass {
  readonly name: "unit" | "browser" | "filtered" | "all";
  readonly files: readonly string[];
  /** False when `bun test` discovers the files itself (by a file filter, or everything). */
  readonly listed: boolean;
  readonly parallel: boolean;
}

/** What a run runs: its `bun test` invocations in order, each with the files it will run. The one
 * place that decides it, read by the runner and by the setup preflight, so the two cannot disagree
 * about which files a run reaches.
 *
 * - A positional file filter drops the mode's list: with both, Bun runs every listed file and the
 *   filter selects nothing. `bun test` then discovers by the filter across the whole repository,
 *   whatever the mode, so the pass's files are every discovered file the filter names (matched as
 *   `bun test` matches them, by path substring).
 * - Flags alone (`--retry=2`, `-t name`) change how the mode's files run, not which.
 * - `all` is the unit files across workers, then the browser files one at a time: they contend for
 *   one machine. With flags and no `--affected` selection it is one discovery pass instead, kept
 *   sequential because it holds the browser files.
 * - `--parallel` belongs to the unit mode alone.
 *
 * A listed pass with no files is left out: `bun test` with an empty list would run everything. */
export const runPasses = (
  mode: Mode,
  groups: Groups,
  passthrough: readonly string[],
  selected: boolean,
): readonly Pass[] => {
  const everything = [...groups.unit, ...groups.e2e];
  const filters = fileFiltersOf(passthrough);
  if (filters.length > 0) {
    const files = everything.filter((file) => filters.some((filter) => file.includes(filter)));
    return [{ name: "filtered", files, listed: false, parallel: mode === "unit" }];
  }
  if (mode === "all" && passthrough.length > 0 && !selected) {
    return [{ name: "all", files: everything, listed: false, parallel: false }];
  }
  const passes: readonly Pass[] =
    mode === "all"
      ? [
          { name: "unit", files: groups.unit, listed: true, parallel: true },
          { name: "browser", files: groups.e2e, listed: true, parallel: false },
        ]
      : [
          {
            name: mode === "unit" ? "unit" : "browser",
            files: filesForMode(mode, groups),
            listed: true,
            parallel: mode === "unit",
          },
        ];
  return passes.filter((pass) => pass.files.length > 0);
};

const USAGE =
  "usage: scripts/test-run.ts [--list] [all|unit|e2e|e2e-terminal|e2e-rest] [--affected[=<ref>]] [--shard=<i>/<n>] [--record-timings=<path>] [bun test arguments...]";

/** A test's default timeout: longer than the default wait, which is 30s for Playwright's own waits
 * and for `until`, `waitFor` and `poll` alike. When the two are equal a stuck wait is cut off by
 * Bun instead of failing inside the test: the wait's own report is lost, and Bun then kills the
 * processes the file started — its test server — so every later test in the file fails too
 * (docs/guides/testing.md). Passed through `budget`, as the `bun:test` preload does with a test's
 * own timeout (scripts/test-timeouts.ts). */
const TEST_TIMEOUT_MS = 45_000;

/** `bun test --timeout <ms> [--parallel | --isolate] <timings flags> <files> <args>`. Only the unit
 * pass runs in parallel: the e2e modes contend for one machine. `CORVI_TEST_SERIAL=1` forces the unit
 * pass into a single process, where a stalled worker teardown cannot hang the run. `--parallel` gives
 * every file its own globals and module registry, so the single process asks for the same with
 * `--isolate`: otherwise a module one file mocked or configured reaches the files after it, and a test
 * passes in one form and fails in the other. */
export const testArgs = (
  files: readonly string[],
  passthrough: readonly string[],
  parallel: boolean,
  timings: readonly string[],
): string[] => [
  "bun",
  "test",
  "--timeout",
  String(budget(TEST_TIMEOUT_MS)),
  ...(parallel ? [process.env.CORVI_TEST_SERIAL === "1" ? "--isolate" : "--parallel"] : []),
  ...timings,
  ...files,
  ...passthrough,
];

/** Where a run leaves its result, relative to the repository root. */
export const RESULT_FILE = ".test-run-result";

/** One pass's counts as Bun's JUnit report gives them. */
export interface Counts {
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
}

/** The counts of a JUnit report, from its `<testsuites>` element; undefined when it has none (the run
 * was cut off before Bun wrote it). */
export const countsOf = (report: string): Counts | undefined => {
  const total = /<testsuites\b[^>]*>/.exec(report)?.[0];
  if (total === undefined) return undefined;
  const count = (name: string): number => Number(new RegExp(`\\b${name}="(\\d+)"`).exec(total)?.[1] ?? 0);
  const failed = count("failures");
  const skipped = count("skipped");
  return { passed: count("tests") - failed - skipped, failed, skipped };
};

/** How one pass ended, for the result line. */
export interface PassResult {
  readonly name: Pass["name"];
  readonly code: number;
  readonly counts: Counts | undefined;
}

/** A run's result on one line: the verdict, then each pass with its counts. A pass that failed with no
 * failed test to count (an error between tests, a crash) says its exit code. */
export const resultLine = (verdict: string, passes: readonly PassResult[]): string => {
  const said = passes.map(({ name, code, counts }) => {
    const parts = [
      ...(counts === undefined || counts.failed === 0 ? [] : [`${counts.failed} failed`]),
      ...(counts === undefined ? [] : [`${counts.passed} passed`]),
      ...(counts === undefined || counts.skipped === 0 ? [] : [`${counts.skipped} skipped`]),
      ...(code !== 0 && (counts?.failed ?? 0) === 0 ? [`exit ${code}`] : []),
    ];
    return parts.length === 0 ? name : `${name} ${parts.join(", ")}`;
  });
  return said.length === 0 ? verdict : `${verdict}: ${said.join("; ")}`;
};

/** Names, to everything a run starts, the directory whose result file that run writes. */
const RESULT_OWNED = "CORVI_TEST_RESULT_ROOT";

/** Whether this runner was started inside a run that writes the same file. */
let resultIsAnothers = false;

/** Take the result file of this directory, unless the run this one is part of has it. */
const claimResult = (): void => {
  resultIsAnothers = process.env[RESULT_OWNED] === process.cwd();
  process.env[RESULT_OWNED] = process.cwd();
};

/** Write the run's line. A file that cannot be written is no reason to fail the run. */
const writeResult = (line: string): void => {
  if (resultIsAnothers) return;
  try {
    writeFileSync(RESULT_FILE, `${process.env.CORVI_TEST_RUN} ${line}\n`);
  } catch (error) {
    console.error(`scripts/test-run.ts: ${RESULT_FILE} not written: ${String(error)}`);
  }
};

/** The child currently running, for the signal handler to forward to and reap. */
let runningChild: ReturnType<typeof Bun.spawn> | undefined;

/** Set once a signal owns the shutdown, so the main flow parks instead of starting another child. */
let terminating = false;

/** Run a child with inherited stdio and resolve its exit code. `env` is passed explicitly:
 * `Bun.spawn` otherwise snapshots the environment as it was when Bun launched. */
const spawnRun = async (cmd: readonly string[]): Promise<number> => {
  const child = Bun.spawn([...cmd], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env: process.env,
  });
  runningChild = child;
  try {
    return await child.exited;
  } finally {
    if (runningChild === child) runningChild = undefined;
  }
};

/** Once a signal owns the shutdown, the main flow must not spawn another child: park it so the
 * signal handler's exit (with the reaped child's code) is the one that lands. */
const stopIfTerminating = async (): Promise<void> => {
  if (terminating) await new Promise<never>(() => {});
};

/** The run's Bun timings flags (`timingsArgs`), set once by `main` before anything runs. */
let runTimings: readonly string[] = timingsArgs(undefined);

const runTests = (
  files: readonly string[],
  passthrough: readonly string[],
  parallel: boolean,
): Promise<number> => spawnRun(testArgs(files, passthrough, parallel, runTimings));

const SIGNAL_EXIT_CODES: ReadonlyArray<readonly [NodeJS.Signals, number]> = [
  ["SIGINT", 130],
  ["SIGTERM", 143],
];

/** How long to wait for a signaled child to exit before cleaning up without it. */
const SIGNAL_REAP_MS = 10_000;

const withTimeout = async (promise: Promise<number | undefined>, ms: number): Promise<number | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/** How the tests ended, once they ran: printed last, after the cleanup's own output. Undefined for a
 * run that stopped before `bun test` (a usage error, a checkout that is not set up) or was
 * interrupted, which have said so themselves. A run that selected no test files passed. */
let verdict: string | undefined;

/** What the result file says of a run that stopped before its tests: refused for its arguments, a
 * checkout that is not set up, a web build that failed. */
let notStarted: string | undefined;

/** How each pass of the last repeat ended, for the result file. */
let passResults: PassResult[] = [];

/** Cleanup is synchronous (`Bun.spawnSync`), so it still runs from the `exit` handler however the
 * process ends. The flag keeps it exactly once. A cleanup failure is swallowed: it must not
 * replace the run's own exit code. */
const installCleanup = (token: string): void => {
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    try {
      // `--quiet`: one line of counts. The paths a run leaves are many, and listed after the test
      // summaries they push the result out of the last screen (or out of a `| tail`).
      Bun.spawnSync(
        ["bun", join(import.meta.dir, "clean-test.ts"), "--kill", "--prune", "--quiet", `--run=${token}`],
        { stdin: "ignore", stdout: "inherit", stderr: "inherit", env: process.env },
      );
    } catch {
      // A cleanup failure must not replace the run's own exit code.
    }
    // The run's last line is its result, whatever was printed above it.
    writeResult(resultLine(verdict ?? notStarted ?? "did not finish", passResults));
    if (verdict !== undefined) console.log(`scripts/test-run.ts: ${verdict}`);
  };
  process.on("exit", cleanup);

  // A signal mirrors the shell's `status=$?; cleanup; exit $status`: forward it to the running
  // child, wait (bounded) for it to exit, then exit with the child's own code. Cleanup happens in
  // the exit handler, after the child is gone, not under its teardown.
  for (const [signal, fallback] of SIGNAL_EXIT_CODES) {
    process.on(signal, () => {
      if (terminating) {
        // A second signal is a force quit; cleanup still runs from the exit handler.
        process.exit(fallback);
        return;
      }
      terminating = true;
      void (async () => {
        const child = runningChild;
        if (child === undefined) {
          process.exit(fallback);
          return;
        }
        try {
          child.kill(signal);
        } catch {
          // The child exited between the signal and the forward.
        }
        // `.catch` keeps the exit unconditional: a rejected `exited` must not leave the parked
        // main flow hanging instead of cleaning up and exiting.
        const exitCode = await withTimeout(
          child.exited.catch(() => undefined),
          SIGNAL_REAP_MS,
        );
        process.exit(exitCode ?? fallback);
      })();
    });
  }
};

const list = (requested: string | undefined, rest: readonly string[]): number => {
  if (!isMode(requested)) {
    console.error(USAGE);
    return 2;
  }
  // The shard is checked first: a bare `--shard 1/2` would otherwise read as a stray argument.
  const problem = shardProblem(rest, requested);
  const shard = shardOf(rest);
  if (problem !== undefined || shard === undefined) {
    console.error(`scripts/test-run.ts: ${problem ?? USAGE}`);
    return 2;
  }
  if (withoutShard(withoutAffected(rest)).length > 0) {
    console.error(USAGE);
    return 2;
  }
  const base = affectedBaseOf(rest);
  const selected =
    base === undefined ? discoverGroups() : affectedGroups(discoverGroups(), requested, base.ref);
  const groups = shardGroups(selected, requested, shard);
  for (const file of filesForMode(requested, groups)) console.log(file);
  return 0;
};

/** Run the passes in order and answer with the first failing exit code, or 0, and the passes that
 * failed. Every pass runs, whatever the one before it did: a failing unit test once kept the
 * browser files from running at all, and "the unit pass failed" then read as "everything else
 * passed". `run` runs one pass and resolves its exit code. */
export const runEvery = async (
  passes: readonly Pass[],
  run: (pass: Pass) => Promise<number>,
): Promise<{ readonly code: number; readonly failed: readonly Pass["name"][] }> => {
  let code = 0;
  const failed: Pass["name"][] = [];
  for (const pass of passes) {
    const passCode = await run(pass);
    if (passCode === 0) continue;
    failed.push(pass.name);
    if (code === 0) code = passCode;
  }
  return { code, failed };
};

/** The run's passes through `bun test`. A run of more than one pass says which failed. */
const runAll = async (
  passes: readonly Pass[],
  passthrough: readonly string[],
  /** The directory the passes' reports go to: the run's own root. */
  reports: string,
): Promise<number> => {
  passResults = [];
  const named = passthrough.some((arg) => arg === "--reporter" || arg.startsWith("--reporter="));
  const { code, failed } = await runEvery(passes, async (pass) => {
    const report = join(reports, `${pass.name}.xml`);
    rmSync(report, { force: true });
    const passCode = await runTests(
      pass.listed ? pass.files : [],
      named ? passthrough : [...passthrough, "--reporter=junit", `--reporter-outfile=${report}`],
      pass.parallel,
    );
    await stopIfTerminating();
    const counts = existsSync(report) ? countsOf(readFileSync(report, "utf8")) : undefined;
    passResults.push({ name: pass.name, code: passCode, counts });
    return passCode;
  });
  if (passes.length > 1 && failed.length > 0) {
    console.error(`scripts/test-run.ts: failed: the ${failed.join(" and the ")} pass`);
  }
  return code;
};

const main = async (): Promise<number> => {
  const args = process.argv.slice(2);

  const misplaced = rootProblem(process.cwd());
  if (misplaced !== undefined) {
    console.error(`scripts/test-run.ts: ${misplaced}`);
    return 2;
  }

  if (args[0] === "--list") return list(args[1], args.slice(2));

  process.env.CORVI_TEST_RUN ||= `${Math.floor(Date.now() / 1000)}.${process.pid}`;
  claimResult();
  const code = await run(args, process.env.CORVI_TEST_RUN);
  if (code !== 0 && verdict === undefined) {
    // Written here too: a run refused for its arguments has no cleanup that would write it.
    notStarted = `did not start (exit ${code})`;
    writeResult(notStarted);
  }
  return code;
};

/** One run of the tests, from its arguments to its exit code. `token` names what it leaves behind. */
const run = async (args: readonly string[], token: string): Promise<number> => {
  const mode = args[0] ?? "all";
  if (!isMode(mode)) {
    console.error(notAMode(mode));
    return 2;
  }
  const bunProblem = bunVersionProblem(Bun.version, requiredBun());
  if (bunProblem !== undefined) {
    console.error(`scripts/test-run.ts: ${bunProblem}`);
    return 4;
  }
  const drift = toolchainDrift(readPinnedToolchain(), { bun: Bun.version, node: runningNode() });
  if (drift !== undefined) console.error(`scripts/test-run.ts: warning: ${drift}`);
  const repeat = repeatOf(args.slice(1));
  if (repeat === undefined) {
    console.error("scripts/test-run.ts: --repeat must be a positive whole number");
    return 2;
  }
  const problem = shardProblem(args.slice(1), mode);
  const shard = shardOf(args.slice(1));
  if (problem !== undefined || shard === undefined) {
    console.error(`scripts/test-run.ts: ${problem ?? USAGE}`);
    return 2;
  }
  const record = recordTimingsOf(args.slice(1));
  if (record === undefined) {
    console.error("scripts/test-run.ts: --record-timings must be --record-timings=<path>");
    return 2;
  }
  runTimings = timingsArgs(record.path);
  const base = affectedBaseOf(args.slice(1));
  const passthrough = withoutRecordTimings(withoutShard(withoutAffected(withoutRepeat(args.slice(1)))));
  if (base !== undefined && fileFiltersOf(passthrough).length > 0) {
    // A file filter replaces the mode's list, so it would silently undo the selection.
    console.error("scripts/test-run.ts: --affected selects the files itself; drop the file filter");
    return 2;
  }
  if (shard.count > 1 && fileFiltersOf(passthrough).length > 0) {
    console.error("scripts/test-run.ts: --shard splits the mode's files; drop the file filter");
    return 2;
  }

  // A Corvi pane exports its own identity, role, question channel and log path; the suite must be
  // hermetic whether it is launched from a pane or a plain shell. Each test sets what it needs.
  for (const name of PANE_VARIABLES) delete process.env[name];
  // The terminal tests run the shell `SHELL` names. One shell everywhere, CI's: a test that leans on
  // another's prompt or directory reports fails here rather than there.
  process.env.SHELL = process.env.CORVI_TEST_SHELL || "/bin/bash";

  const tmp = testTempBase();
  // Claimed through the shared rule (`claimRunPidFile`, @corvi/test-support/temp): a stale file naming a dead pid is
  // taken over — a caller may export a token a crashed run used — while a live run's file and any
  // symlink planted in the shared temp base are left alone. Left alone, the run simply has no
  // pid-file of its own (stale or foreign), which only weakens the default purge's liveness guess;
  // `--run=<token>` is exact and never consults it.
  claimRunPidFile(tmp, token, process.pid);
  const root = mkdtempSync(join(tmp, `corvi-${token}-root-`));
  Object.assign(process.env, isolatedEnv(root), isolateGit(root));

  installCleanup(token);
  writeResult("running");
  if (!resultIsAnothers) console.error(`scripts/test-run.ts: run ${token}, its result in ${RESULT_FILE}`);

  const discovered = discoverGroups();

  // The guard runs before `build:web` so a doomed invocation does not pay for a web build. `all`
  // composes whatever was found and stays unguarded.
  if (mode !== "all" && filesForMode(mode, discovered).length === 0) {
    console.error(`scripts/test-run.ts: the ${mode} group matched no test files`);
    return 3;
  }

  const selected = base === undefined ? discovered : affectedGroups(discovered, mode, base.ref);
  const groups = shardGroups(selected, mode, shard);
  // Nothing affected (or an empty shard) is a pass, not a reason to let `bun test` discover the
  // whole suite: an empty file list would run everything.
  if ((base !== undefined || shard.count > 1) && filesForMode(mode, groups).length === 0) {
    verdict = "passed (no test files selected)";
    return 0;
  }

  const passes = runPasses(mode, groups, passthrough, base !== undefined);
  const facts = await readSetupFacts(
    passes.flatMap((pass) => pass.files),
    groups,
  );
  const setup = setupProblems(facts);
  if (setup.length > 0) {
    console.error(
      ["scripts/test-run.ts: this checkout is not set up:", ...setup.map((problem) => `  - ${problem}`)].join(
        "\n",
      ) + `\n${setupHint(facts)}`,
    );
    return 5;
  }

  // At once when it is there already.
  const hostCode = await spawnRun(["bun", "run", "build:host"]);
  await stopIfTerminating();
  if (hostCode !== 0) return hostCode;

  const runFiles = passes.flatMap((pass) => pass.files);
  if (webBuildNeeded(runFiles, groups, existsSync(join(pageDir(), "index.html")))) {
    const buildCode = await spawnRun(["bun", "run", "build:web"]);
    await stopIfTerminating();
    if (buildCode !== 0) return buildCode;
  } else {
    console.error(
      `scripts/test-run.ts: no browser test selected; using the web bundle already in ${relative(process.cwd(), pageDir()) || "."} (bun run build:web to refresh it)`,
    );
  }

  let code = 0;
  for (let round = 1; round <= repeat; round++) {
    if (repeat > 1) console.log(`repeat ${round}/${repeat}`);
    code = await runAll(passes, passthrough, root);
    if (code !== 0) break;
  }
  verdict = code === 0 ? "passed" : `FAILED (exit ${code})`;
  return code;
};

if (import.meta.main) {
  let code = 1;
  try {
    code = await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  }
  process.exit(code);
}
