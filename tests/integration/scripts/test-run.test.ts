import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { testTempDir, waitFor, withEnv } from "../helpers.ts";
import {
  affectedBaseOf,
  bunVersionProblem,
  ELECTRON_RUNTIME_TEST,
  ELECTRON_TESTS,
  classify,
  countsOf,
  webBuildNeeded,
  discoverGroups,
  discoverTestFiles,
  fileFiltersOf,
  filesForMode,
  filterGroups,
  importsBrowserAtRuntime,
  isMode,
  notAMode,
  isTerminalGroup,
  recordTimingsOf,
  pinnedToolchain,
  repeatOf,
  RESULT_FILE,
  resultLine,
  runEvery,
  runPasses,
  selectAffected,
  setupHint,
  setupProblems,
  shardFiles,
  shardOf,
  toolchainDrift,
  shardProblem,
  standaloneScripts,
  testArgs,
  timingsArgs,
  withoutAffected,
  withoutRecordTimings,
  withoutRepeat,
  withoutShard,
} from "../../../scripts/test-run.ts";
import {
  affectedBy,
  discoverWorkspaces,
  findLeftoverWorkspaceDirs,
  isProse,
  reducedImports,
  workspaceOf,
  toMermaid,
  withGraph,
  type Workspace,
} from "../../../scripts/graph.ts";

/**
 * The runner's classification is the only place that decides which files a mode runs, so these
 * pin the partition instead of restating the rule: terminal and rest split the browser e2e files,
 * and browser e2e plus unit split everything discovered.
 */

test("terminal and rest partition the browser e2e files", () => {
  const groups = discoverGroups();
  expect(groups.e2eTerminal.length).toBeGreaterThan(0);
  expect(groups.e2eRest.length).toBeGreaterThan(0);
  // Every e2e file is on exactly one side, decided by the same name rule the runner uses.
  for (const file of groups.e2e) {
    expect(isTerminalGroup(file)).toBe(groups.e2eTerminal.includes(file));
  }
  // `e2e` is the two groups together: nothing dropped, nothing duplicated.
  expect([...groups.e2e].sort()).toEqual([...groups.e2eTerminal, ...groups.e2eRest].sort());
  expect(new Set(groups.e2e).size).toBe(groups.e2e.length);
  expect(groups.e2eTerminal.filter((file) => groups.e2eRest.includes(file))).toEqual([]);
});

test("browser e2e and unit partition every discovered test file", () => {
  const groups = discoverGroups();
  const discovered = discoverTestFiles();
  expect([...groups.unit, ...groups.e2e].sort()).toEqual([...discovered].sort());
  expect(new Set(discovered).size).toBe(discovered.length);
  expect(groups.unit.filter((file) => groups.e2e.includes(file))).toEqual([]);
});

test("each mode maps to its files", () => {
  const groups = discoverGroups();
  expect(filesForMode("unit", groups)).toEqual(groups.unit);
  expect(filesForMode("e2e-terminal", groups)).toEqual(groups.e2eTerminal);
  expect(filesForMode("e2e-rest", groups)).toEqual(groups.e2eRest);
  expect(filesForMode("e2e", groups)).toEqual([...groups.e2eTerminal, ...groups.e2eRest]);
  expect(filesForMode("all", groups)).toEqual([...groups.unit, ...groups.e2eTerminal, ...groups.e2eRest]);
});

test("the modes are the documented set; a typo is not a mode", () => {
  for (const mode of ["all", "unit", "e2e", "e2e-terminal", "e2e-rest"]) {
    expect(isMode(mode)).toBe(true);
  }
  expect(isMode("e2e-all")).toBe(false);
  expect(isMode("")).toBe(false);
  expect(isMode(undefined)).toBe(false);
  // The usual other name for the browser tests says which mode it is.
  expect(notAMode("browser")).toContain('the browser tests are "e2e"');
  expect(notAMode("e2e-all")).not.toContain("browser tests");
});

test("classification is the line-oriented Playwright import or a shared launch helper", () => {
  expect(importsBrowserAtRuntime('import { chromium } from "playwright";')).toBe(true);
  expect(importsBrowserAtRuntime('  import { chromium, firefox } from "playwright";')).toBe(true);
  expect(importsBrowserAtRuntime('import {\n  chromium,\n} from "playwright";')).toBe(false);
  expect(importsBrowserAtRuntime('import type { Browser } from "playwright";')).toBe(false);
  expect(importsBrowserAtRuntime('import { chromium } from "playwright-core";')).toBe(false);
  // Playwright's Electron drives a window too: the app's own, under an X server of the test's.
  expect(importsBrowserAtRuntime('import { _electron, type Page } from "playwright";')).toBe(true);
  // The page tests launch through the shared helper, so that import is the browser signal now.
  expect(importsBrowserAtRuntime('import {\n  openBrowser,\n} from "./helpers.ts";')).toBe(true);
  // A file that launches the browser itself names the helper and no engine at all.
  expect(importsBrowserAtRuntime('import {\n  launchBrowser,\n  testTempDir,\n} from "./helpers.ts";')).toBe(
    true,
  );
  expect(importsBrowserAtRuntime('import { browserAvailable } from "./helpers.ts";')).toBe(true);
  // A unit file imports from the same helpers without launching anything.
  expect(importsBrowserAtRuntime('import { runEffect } from "./helpers.ts";')).toBe(false);
  // A group directory's files import the helpers from one level up.
  expect(importsBrowserAtRuntime('import { openBrowser } from "../helpers.ts";')).toBe(true);
  expect(importsBrowserAtRuntime('import { runEffect } from "../helpers.ts";')).toBe(false);
  // A UI package's page tests launch through the package's page harness.
  expect(importsBrowserAtRuntime('import { usePageHarness } from "./page/harness.ts";')).toBe(true);
  expect(importsBrowserAtRuntime('import { startFakeCorvi } from "./page/server.ts";')).toBe(false);
  expect(isTerminalGroup("tests/integration/e2e/terminal/terminal.test.ts")).toBe(true);
  expect(isTerminalGroup("tests/integration/e2e/terminal/terminalAcceptance.test.ts")).toBe(true);
  expect(isTerminalGroup("tests/integration/e2e/pages.test.ts")).toBe(false);
  // The group is the directory, not a file name: a terminal-named file elsewhere is not in it.
  expect(isTerminalGroup("tests/integration/e2e/terminalThing.test.ts")).toBe(false);
  expect(classify("tests/integration/e2e/pages.test.ts", 'import { chromium } from "playwright";')).toBe(
    "e2e-rest",
  );
  expect(
    classify("tests/integration/e2e/pages.test.ts", 'import {\n  openBrowser,\n} from "./helpers.ts";'),
  ).toBe("e2e-rest");
  expect(
    classify("tests/integration/e2e/terminal/terminal.test.ts", 'import { chromium } from "playwright";'),
  ).toBe("e2e-terminal");
  expect(
    classify(
      "tests/integration/e2e/terminal/terminal.test.ts",
      'import { launchBrowser } from "./helpers.ts";',
    ),
  ).toBe("e2e-terminal");
  expect(classify("tests/integration/e2e/terminal/terminal.test.ts", "// no browser import")).toBe("unit");
  // A package's page tests launch through test-support's browser helpers; the terminal pane's run
  // a host, so they are in the terminal group, and any other package's in the rest.
  const packageLaunch = 'import { browserAvailable, launchBrowser } from "@corvi/test-support/browser";';
  expect(importsBrowserAtRuntime(packageLaunch)).toBe(true);
  expect(importsBrowserAtRuntime('import { watchPage } from "@corvi/test-support/browser";')).toBe(false);
  expect(classify("packages/ui-terminal/test/pane.test.ts", packageLaunch)).toBe("e2e-terminal");
  expect(classify("packages/ui-terminal/test/socketTarget.test.ts", "// no browser import")).toBe("unit");
  expect(classify("packages/ui-other/test/page.test.ts", packageLaunch)).toBe("e2e-rest");
});

test("a temp fixture: a single-line import is e2e, multi-line and type-only are unit", () => {
  const root = mkdtempSync(join(tmpdir(), "test-run-fixture-"));
  try {
    mkdirSync(join(root, "test"), { recursive: true });
    mkdirSync(join(root, "tests/integration/e2e/terminal"), { recursive: true });
    writeFileSync(join(root, "test/single.test.ts"), 'import { chromium } from "playwright";\n');
    writeFileSync(join(root, "test/multi.test.ts"), 'import {\n  chromium,\n} from "playwright";\n');
    writeFileSync(join(root, "test/type-only.test.ts"), 'import type { Page } from "playwright";\n');
    writeFileSync(
      join(root, "tests/integration/e2e/terminal/thing.test.ts"),
      'import { chromium } from "playwright";\n',
    );
    writeFileSync(join(root, "test/other.test.ts"), "// not a browser file\n");
    writeFileSync(join(root, "test/engine.test.ts"), 'import {\n  openBrowser,\n} from "./helpers.ts";\n');
    writeFileSync(join(root, "test/launch.test.ts"), 'import {\n  launchBrowser,\n} from "./helpers.ts";\n');
    writeFileSync(join(root, "test/unit.test.ts"), 'import { runEffect } from "./helpers.ts";\n');

    const groups = discoverGroups(root);
    expect(groups.e2eTerminal).toEqual(["tests/integration/e2e/terminal/thing.test.ts"]);
    expect(groups.e2eRest).toEqual(["test/engine.test.ts", "test/launch.test.ts", "test/single.test.ts"]);
    expect(groups.unit).toEqual([
      "test/multi.test.ts",
      "test/other.test.ts",
      "test/type-only.test.ts",
      "test/unit.test.ts",
    ]);
    expect(groups.e2e).toEqual([
      "tests/integration/e2e/terminal/thing.test.ts",
      "test/engine.test.ts",
      "test/launch.test.ts",
      "test/single.test.ts",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a positional argument is a file filter; a flag's value is not", () => {
  expect(fileFiltersOf(["subagentsCard"])).toEqual(["subagentsCard"]);
  expect(fileFiltersOf(["test/subagentsCard.page.test.ts"])).toEqual(["test/subagentsCard.page.test.ts"]);
  expect(fileFiltersOf(["--retry=2", "subagentsCard"])).toEqual(["subagentsCard"]);
  // `-t` and its name are one argument pair: the name must not read as a file.
  expect(fileFiltersOf(["-t", "a change's page id", "gateway"])).toEqual(["gateway"]);
  expect(fileFiltersOf(["--test-name-pattern", "the card"])).toEqual([]);
  expect(fileFiltersOf(["--timeout", "30000", "--parallel"])).toEqual([]);
});

/** A run's passes as `[name, files handed to bun test or "discovers", parallel]`. */
const passesOf = (
  mode: Parameters<typeof runPasses>[0],
  groups: Parameters<typeof runPasses>[1],
  passthrough: readonly string[],
  selected = false,
): unknown[] =>
  runPasses(mode, groups, passthrough, selected).map((pass) => [
    pass.name,
    pass.listed ? pass.files : "discovers",
    pass.parallel,
  ]);

const PASS_GROUPS = {
  unit: ["test/a.test.ts"],
  e2eTerminal: ["tests/integration/e2e/terminal/t.test.ts"],
  e2eRest: ["test/b.page.test.ts"],
  e2e: ["tests/integration/e2e/terminal/t.test.ts", "test/b.page.test.ts"],
};

test("all is the unit files across workers, then the browser files one at a time", () => {
  expect(passesOf("all", PASS_GROUPS, [])).toEqual([
    ["unit", PASS_GROUPS.unit, true],
    ["browser", PASS_GROUPS.e2e, false],
  ]);
  // A pass with no files is left out: an empty list would make `bun test` run everything.
  expect(passesOf("all", { ...PASS_GROUPS, unit: [] }, [])).toEqual([["browser", PASS_GROUPS.e2e, false]]);
  expect(passesOf("unit", { ...PASS_GROUPS, unit: [] }, [])).toEqual([]);
});

test("a failing unit pass does not keep the browser pass from running", async () => {
  const passes = runPasses("all", PASS_GROUPS, [], false);
  const ran: string[] = [];
  const codes: Record<string, number> = { unit: 1, browser: 0 };
  const run = (pass: (typeof passes)[number]): Promise<number> => {
    ran.push(pass.name);
    return Promise.resolve(codes[pass.name] ?? 0);
  };
  expect(await runEvery(passes, run)).toEqual({ code: 1, failed: ["unit"] });
  expect(ran).toEqual(["unit", "browser"]);

  // The first failing code is the run's, and every failed pass is named.
  codes.unit = 3;
  codes.browser = 7;
  expect(await runEvery(passes, run)).toEqual({ code: 3, failed: ["unit", "browser"] });
  codes.unit = 0;
  expect(await runEvery(passes, run)).toEqual({ code: 7, failed: ["browser"] });
  codes.browser = 0;
  expect(await runEvery(passes, run)).toEqual({ code: 0, failed: [] });
});

test("a pass-through all run keeps the browser files sequential", () => {
  // `all` with a flag is one discovery pass, but the browser files still contend for one machine.
  expect(passesOf("all", PASS_GROUPS, ["--retry=2"])).toEqual([["all", "discovers", false]]);
  // An `--affected` run keeps its selection and hands the flag to both passes instead.
  expect(passesOf("all", PASS_GROUPS, ["--retry=2"], true)).toEqual([
    ["unit", PASS_GROUPS.unit, true],
    ["browser", PASS_GROUPS.e2e, false],
  ]);
});

test("a filter drops the mode's file list so Bun discovers what it names", () => {
  // A list plus a positional runs every listed file and drops the filter, so the list has to go.
  expect(passesOf("e2e-rest", PASS_GROUPS, ["subagentsCard"])).toEqual([["filtered", "discovers", false]]);
  expect(passesOf("e2e", PASS_GROUPS, ["test/b"])).toEqual([["filtered", "discovers", false]]);
  expect(passesOf("unit", PASS_GROUPS, ["gateway"])).toEqual([["filtered", "discovers", true]]);

  // Flags change how the mode's files run, not which: `-t` still filters names within them.
  expect(passesOf("e2e-rest", PASS_GROUPS, ["--retry=2"])).toEqual([["browser", PASS_GROUPS.e2eRest, false]]);
  expect(passesOf("unit", PASS_GROUPS, ["-t", "the card lists"])).toEqual([["unit", PASS_GROUPS.unit, true]]);
  expect(passesOf("unit", PASS_GROUPS, [])).toEqual([["unit", PASS_GROUPS.unit, true]]);
});

test("a Bun older than engines.bun is refused, naming the fix", () => {
  expect(bunVersionProblem("1.4.4", ">=1.4.4")).toBeUndefined();
  expect(bunVersionProblem("1.5.0", ">=1.4.4")).toBeUndefined();
  expect(bunVersionProblem("1.3.14", ">=1.4.4")).toBe(
    "bun 1.3.14 does not satisfy package.json engines.bun (>=1.4.4): run `bun upgrade`",
  );
  // No requirement declared: any Bun runs.
  expect(bunVersionProblem("1.3.14", undefined)).toBeUndefined();
});

test("a checkout that is not set up is refused with what is missing, a browser the run needs included", () => {
  const ready = { nodeModules: true, chromium: true, browserFiles: 0 } as const;
  expect(setupProblems(ready)).toEqual([]);
  // Without node_modules nothing else can be read, and that one line is the whole story.
  expect(setupProblems({ ...ready, nodeModules: false, chromium: false, browserFiles: 3 })).toEqual([
    "no node_modules: the dependencies are not installed",
  ]);
  expect(setupProblems({ ...ready, electron: { _tag: "NoPackage" } })).toEqual([
    "the electron package is not installed",
  ]);
  expect(setupProblems({ ...ready, electron: { _tag: "Package", packageVersion: "45.6.1" } })).toEqual([
    `the Electron binary is not downloaded (${ELECTRON_TESTS.join(" and ")} need it)`,
  ]);
  expect(
    setupProblems({
      ...ready,
      electron: { _tag: "Package", binaryVersion: "45.6.0", packageVersion: "45.6.1" },
    }),
  ).toEqual(["the Electron binary is 45.6.0 but the electron package is 45.6.1"]);
  expect(
    setupProblems({
      ...ready,
      electron: { _tag: "Package", binaryVersion: "45.6.1", packageVersion: "45.6.1" },
    }),
  ).toEqual([]);
  // The browser files would only skip without Chromium, and a run of skips reads like a pass: a
  // refusal, but only when the run selects some.
  expect(setupProblems({ ...ready, chromium: false, browserFiles: 2 })).toEqual([
    "Playwright's Chromium is not installed (2 selected browser test files need it)",
  ]);
  expect(setupProblems({ ...ready, chromium: false })).toEqual([]);
  // A removed package's leftover folder is named, to be removed by hand.
  expect(setupProblems({ ...ready, leftovers: ["packages/actions"] })).toEqual([
    "packages/actions is left over from a removed package (only its node_modules): remove it",
  ]);
  // `bun run setup` removes no leftover: a run refused for those alone does not send you there.
  expect(setupHint({ ...ready, leftovers: ["packages/actions"] })).toBe(
    "remove the leftover folders, then run the tests again",
  );
  expect(setupHint({ ...ready, chromium: false, browserFiles: 1 })).toContain("run `bun run setup`");
  expect(
    setupHint({ ...ready, chromium: false, browserFiles: 1, leftovers: ["packages/actions"] }),
  ).toContain("remove the leftover folders and run `bun run setup`");
  // Every missing piece is listed, so one look says what `bun run setup` will fix.
  expect(
    setupProblems({ ...ready, electron: { _tag: "NoPackage" }, chromium: false, browserFiles: 1 }),
  ).toEqual([
    "the electron package is not installed",
    "Playwright's Chromium is not installed (1 selected browser test file needs it)",
  ]);
});

test("the setup check sees what a run hands bun test: the mode's list, or a filter's discovery", () => {
  const groups = {
    unit: ["apps/a/test/a.test.ts", ELECTRON_RUNTIME_TEST],
    e2eTerminal: ["tests/integration/e2e/terminal/t.test.ts"],
    e2eRest: ["tests/integration/e2e/r.test.ts"],
    e2e: ["tests/integration/e2e/terminal/t.test.ts", "tests/integration/e2e/r.test.ts"],
  };
  const files = (mode: "unit" | "e2e" | "all", passthrough: readonly string[]): readonly string[] =>
    runPasses(mode, groups, passthrough, false).flatMap((pass) => pass.files);
  expect(files("unit", [])).toEqual(groups.unit);
  expect(files("e2e", [])).toEqual(groups.e2e);
  expect(files("all", ["--retry=2"])).toEqual([...groups.unit, ...groups.e2e]);
  // A filter drops the mode's list, so it selects from every discovered file, not the mode's.
  expect(files("e2e", ["node-runtime"])).toEqual([ELECTRON_RUNTIME_TEST]);
  expect(files("unit", ["e2e/r"])).toEqual(["tests/integration/e2e/r.test.ts"]);
});

test("the Electron tests the setup check names are real test files", () => {
  expect(discoverTestFiles()).toEqual(expect.arrayContaining([...ELECTRON_TESTS]));
});

test(".tool-versions pins are read in asdf's and mise's spelling", () => {
  expect(pinnedToolchain("bun 1.4.5\nnodejs 26.14.0\n")).toEqual({ bun: "1.4.5", node: "26.14.0" });
  expect(pinnedToolchain("node v26.14.0\n# comment\nbun\t1.4.5\n")).toEqual({
    bun: "1.4.5",
    node: "26.14.0",
  });
  // One strict format: setup-node cannot read a `nodejs` line with trailing whitespace.
  expect(pinnedToolchain("bun 1.4.5 \nnodejs 26.14.0  \n")).toEqual({ bun: undefined, node: undefined });
  expect(pinnedToolchain("python 3.13.1\n")).toEqual({ bun: undefined, node: undefined });
});

test("a toolchain other than the pinned one is named, and an unread version is not drift", () => {
  const pinned = { bun: "1.4.5", node: "26.14.0" };
  expect(toolchainDrift(pinned, { bun: "1.4.5", node: "26.14.0" })).toBeUndefined();
  expect(toolchainDrift(pinned, { bun: "1.4.5", node: "26.13.1" })).toBe(
    "running node 26.13.1 (pinned 26.14.0): .tool-versions is the pair CI runs; mise or asdf switch to it",
  );
  expect(toolchainDrift(pinned, { bun: "1.5.0", node: "26.13.1" })).toBe(
    "running bun 1.5.0 (pinned 1.4.5), node 26.13.1 (pinned 26.14.0): .tool-versions is the pair CI runs; mise or asdf switch to it",
  );
  expect(toolchainDrift(pinned, { bun: "1.4.5", node: undefined })).toBeUndefined();
  expect(
    toolchainDrift({ bun: undefined, node: undefined }, { bun: "1.5.0", node: "24.0.0" }),
  ).toBeUndefined();
});

test("--repeat is the runner's flag, not Bun's, and a malformed count is refused", () => {
  expect(repeatOf([])).toBe(1);
  expect(repeatOf(["--repeat=5"])).toBe(5);
  expect(repeatOf(["--repeat=0"])).toBeUndefined();
  expect(repeatOf(["--repeat=two"])).toBeUndefined();
  expect(withoutRepeat(["-t", "a name", "--repeat=3", "test/a.test.ts"])).toEqual([
    "-t",
    "a name",
    "test/a.test.ts",
  ]);
});

/** A small graph in the shape of the real one: an app over a capability over the contracts, and an
 * integration nothing imports. */
const WORKSPACES: readonly Workspace[] = [
  { name: "@x/contracts", dir: "packages/contracts", imports: [], runtime: {} },
  { name: "@x/terminals", dir: "packages/terminals", imports: ["@x/contracts"], runtime: {} },
  { name: "@x/terminals-extra", dir: "packages/terminals-extra", imports: [], runtime: {} },
  { name: "@x/server", dir: "apps/server", imports: ["@x/contracts", "@x/terminals"], runtime: {} },
  { name: "@x/pi", dir: "integrations/pi", imports: [], runtime: {} },
];

const TESTS = [
  "packages/contracts/test/a.test.ts",
  "packages/terminals/test/b.test.ts",
  "packages/terminals-extra/test/c.test.ts",
  "integrations/pi/test/d.test.ts",
  "test/server/app.test.ts",
] as const;

const selected = (changed: readonly string[]): readonly string[] =>
  selectAffected(TESTS, affectedBy(changed, WORKSPACES), WORKSPACES);

test("a changed workspace selects itself and its dependents, never its dependencies", () => {
  const affected = affectedBy(["packages/terminals/src/model.ts"], WORKSPACES);
  expect(affected.kind).toBe("workspaces");
  if (affected.kind !== "workspaces") return;
  expect([...affected.reasons.keys()].sort()).toEqual(["@x/server", "@x/terminals"]);
  expect(affected.reasons.get("@x/terminals")).toBe("changed (packages/terminals/src/model.ts)");
  expect(affected.reasons.get("@x/server")).toBe("imports @x/terminals");
  // A directory that merely shares a prefix is another workspace.
  expect(selected(["packages/terminals/src/model.ts"])).toEqual([
    "packages/terminals/test/b.test.ts",
    "test/server/app.test.ts",
  ]);
});

test("dependents are followed transitively", () => {
  expect(selected(["packages/contracts/src/api.ts"])).toEqual([
    "packages/contracts/test/a.test.ts",
    "packages/terminals/test/b.test.ts",
    "test/server/app.test.ts",
  ]);
});

test("the application's tests run whenever any workspace is affected", () => {
  // `test/` sits outside every workspace and exercises the assembled application, which reaches
  // even the integrations nothing imports (their reporters are loaded by path).
  expect(selected(["integrations/pi/src/index.ts"])).toEqual([
    "integrations/pi/test/d.test.ts",
    "test/server/app.test.ts",
  ]);
  expect(selected(["apps/server/src/server.ts"])).toEqual(["test/server/app.test.ts"]);
});

test("a changed file outside every workspace selects everything; prose selects nothing", () => {
  for (const shared of [
    "bun.lock",
    "package.json",
    "scripts/test-run.ts",
    "test/helpers.ts",
    ".github/workflows/ci.yml",
  ]) {
    expect(affectedBy([shared], WORKSPACES)).toEqual({ kind: "all", because: shared });
    expect(selected([shared])).toEqual(TESTS);
  }
  expect(selected(["docs/guides/testing.md", "AGENTS.md", "README.md"])).toEqual([]);
  // Markdown inside a workspace is part of it: some of it is data.
  expect(isProse("packages/terminals/builtins/brief.md")).toBe(false);
  expect(selected(["packages/terminals/builtins/brief.md"])).toContain("packages/terminals/test/b.test.ts");
  // A change to a test file is a change to its workspace.
  expect(selected(["integrations/pi/test/d.test.ts"])).toContain("integrations/pi/test/d.test.ts");
});

test("filtering keeps the browser groups in run order", () => {
  const groups = {
    unit: ["u1", "u2"],
    e2eTerminal: ["t1", "t2"],
    e2eRest: ["r1"],
    e2e: ["t1", "t2", "r1"],
  };
  expect(filterGroups(groups, (file) => file !== "t1" && file !== "u2")).toEqual({
    unit: ["u1"],
    e2eTerminal: ["t2"],
    e2eRest: ["r1"],
    e2e: ["t2", "r1"],
  });
});

test("--affected is the runner's flag, with an optional base ref", () => {
  expect(affectedBaseOf(["--retry=2"])).toBeUndefined();
  expect(affectedBaseOf(["--affected"])).toEqual({ ref: undefined });
  expect(affectedBaseOf(["--affected="])).toEqual({ ref: undefined });
  expect(affectedBaseOf(["--affected=abc123"])).toEqual({ ref: "abc123" });
  expect(withoutAffected(["--affected=abc123", "-t", "name"])).toEqual(["-t", "name"]);
});

test("the workspaces and their graph come from the manifests", () => {
  const root = mkdtempSync(join(tmpdir(), "test-run-workspaces-"));
  try {
    const manifest = (dir: string, content: object): void => {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, "package.json"), JSON.stringify(content));
    };
    manifest(".", { name: "root", workspaces: { packages: ["apps/*", "packages/*"] } });
    writeFileSync(
      join(root, "architecture.json"),
      JSON.stringify({
        packages: { "@x/app": { dependsOn: [], runtime: { "@x/base": "reads its files" } } },
      }),
    );
    manifest("packages/base", { name: "@x/base", dependencies: { effect: "1" } });
    manifest("packages/feature", { name: "@x/feature", devDependencies: { "@x/base": "workspace:*" } });
    manifest("apps/app", {
      name: "@x/app",
      dependencies: { "@x/feature": "workspace:*", "@x/base": "workspace:*" },
    });
    // A folder without a manifest is not a workspace; one that also kept its node_modules is what a
    // removed package left behind.
    mkdirSync(join(root, "packages", "leftover"), { recursive: true });
    mkdirSync(join(root, "packages", "removed", "node_modules", "effect"), { recursive: true });
    expect(findLeftoverWorkspaceDirs(root)).toEqual(["packages/removed"]);
    expect(discoverWorkspaces(root)).toEqual([
      {
        name: "@x/app",
        dir: "apps/app",
        imports: ["@x/base", "@x/feature"],
        runtime: { "@x/base": "reads its files" },
      },
      { name: "@x/base", dir: "packages/base", imports: [], runtime: {} },
      { name: "@x/feature", dir: "packages/feature", imports: ["@x/base"], runtime: {} },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every workspace is discovered; a workspace's test files are where boundaries checks them", () => {
  const workspaces = discoverWorkspaces();
  expect(workspaces.map((workspace) => workspace.name)).toContain("@corvi/terminals");
  expect(workspaces.map((workspace) => workspace.name)).toContain("@corvi/server");
  // An integration workspace's tests may be anywhere in it: boundaries checks its whole directory.
  const rules = (
    JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "..", "architecture.json"), "utf8")) as {
      packages: Record<string, { integration?: boolean }>;
    }
  ).packages;
  for (const file of discoverTestFiles()) {
    // A workspace may sit inside another (a harness's Corvi side, `integrations/<harness>/harness`):
    // a file is the deepest one's, as the runner selects it.
    const owner = workspaceOf(file, workspaces);
    // Every test belongs to a workspace: none is left to run on every change by accident.
    expect({ file, owned: owner !== undefined }).toEqual({ file, owned: true });
    const owners = owner === undefined ? [] : [owner];
    // `bun run boundaries` checks the imports under these two folders; a test elsewhere in a
    // workspace would be selected without its imports being checked as graph edges.
    for (const owner of owners)
      if (rules[owner.name]?.integration !== true)
        expect([`${owner.dir}/src/`, `${owner.dir}/test/`].some((folder) => file.startsWith(folder))).toBe(
          true,
        );
  }
});

test("a runtime edge does not select: a workspace's tests reach only what they import", () => {
  // The server serves the web bundle and the desktop app starts the server, but neither's own
  // tests do: a test that reaches another workspace by path belongs in the integration workspace,
  // which imports everything. So a web change selects web and what imports it, nothing more.
  const workspaces: readonly Workspace[] = [
    { name: "@x/web", dir: "apps/web", imports: [], runtime: {} },
    { name: "@x/server", dir: "apps/server", imports: [], runtime: { "@x/web": "serves its bundle" } },
    { name: "@x/desktop", dir: "apps/desktop", imports: ["@x/web"], runtime: { "@x/server": "starts it" } },
    {
      name: "@x/integration-tests",
      dir: "tests/integration",
      imports: ["@x/desktop", "@x/server", "@x/web"],
      runtime: {},
    },
  ];
  const affected = affectedBy(["apps/web/src/app.tsx"], workspaces);
  expect(affected.kind === "workspaces" && Object.fromEntries(affected.reasons)).toEqual({
    "@x/web": "changed (apps/web/src/app.tsx)",
    "@x/desktop": "imports @x/web",
    "@x/integration-tests": "imports @x/web",
  });
});

test("the drawn graph drops import edges another path implies, and keeps runtime edges", () => {
  const workspaces: readonly Workspace[] = [
    {
      name: "@x/app",
      dir: "apps/app",
      imports: ["@x/contracts", "@x/feature"],
      runtime: { "@x/tool": 'runs "it"' },
    },
    { name: "@x/contracts", dir: "packages/contracts", imports: [], runtime: {} },
    { name: "@x/feature", dir: "packages/feature", imports: ["@x/contracts"], runtime: {} },
    { name: "@x/tool", dir: "integrations/tool", imports: [], runtime: {} },
  ];
  expect(Object.fromEntries(reducedImports(workspaces))).toEqual({
    "@x/app": ["@x/feature"],
    "@x/contracts": [],
    "@x/feature": ["@x/contracts"],
    "@x/tool": [],
  });
  const mermaid = toMermaid(workspaces);
  expect(mermaid).toContain("  app --> feature\n");
  expect(mermaid).not.toContain("app --> contracts");
  expect(mermaid).toContain(`  app -. "runs 'it'" .-> tool\n`);
  expect(mermaid).toContain('  subgraph integrations["Integrations"]');
});

test("the guide's generated graph is replaced between its markers", () => {
  const doc =
    "intro\n<!-- graph:begin (generated by `bun run graph --write`; do not edit) -->\nold\n<!-- graph:end -->\nrest\n";
  expect(withGraph(doc, "flowchart LR\n")).toBe(
    "intro\n<!-- graph:begin (generated by `bun run graph --write`; do not edit) -->\n\n```mermaid\nflowchart LR\n```\n\n<!-- graph:end -->\nrest\n",
  );
  // Whether the guide's copy is current is `bun run graph --check`, which CI runs on every push.
  expect(() => withGraph("no markers", "x")).toThrow("has no");
});

/** The runner as a command, in `cwd`, with a run token of its own: an inner run's cleanup must
 * never reach the outer run's resources. */
const RUNNER = join(import.meta.dir, "..", "..", "..", "scripts", "test-run.ts");
const runner = (
  cwd: string,
  args: readonly string[],
  extraEnv: Readonly<Record<string, string>> = {},
): { code: number | null; stdout: string; stderr: string } => {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.CORVI_TEST_RUN;
  delete env.CORVI_TEST_TIMINGS;
  Object.assign(env, extraEnv);
  const result = Bun.spawnSync(["bun", RUNNER, ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
};

const lines = (text: string): string[] => text.split("\n").filter((line) => line.length > 0);

const gitIn = (cwd: string, ...args: string[]): string => {
  const result = Bun.spawnSync(
    ["git", "-c", "user.email=test@example.com", "-c", "user.name=test", ...args],
    {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
};

/** A repository with three workspaces (a, b, c), each with a source and a test, plus an
 * application test outside every workspace; committed once, so that commit is the base. */
const affectedRepo = async (): Promise<{ readonly root: string; readonly base: string }> => {
  const root = await testTempDir("affected-repo");
  await Bun.write(
    join(root, "package.json"),
    // The runner builds the terminal host first, and there is none here.
    JSON.stringify({ name: "fixture", workspaces: ["packages/*"], scripts: { "build:host": "true" } }),
  );
  for (const name of ["a", "b", "c"]) {
    await Bun.write(join(root, "packages", name, "package.json"), JSON.stringify({ name: `@x/${name}` }));
    await Bun.write(join(root, "packages", name, "src", `${name}.ts`), `export const ${name} = 1;\n`);
    await Bun.write(join(root, "packages", name, "test", `${name}.test.ts`), 'test("t", () => {});\n');
  }
  await Bun.write(join(root, "test", "app.test.ts"), 'test("t", () => {});\n');
  // As the repository's own: a run's result file is no change.
  await Bun.write(join(root, ".gitignore"), `${RESULT_FILE}\nnode_modules\n`);
  gitIn(root, "init", "-q");
  gitIn(root, "add", "-A");
  gitIn(root, "commit", "-q", "-m", "base");
  return { root, base: gitIn(root, "rev-parse", "HEAD") };
};

const listAffected = (root: string, base: string): readonly string[] => {
  const result = runner(root, ["--list", "unit", `--affected=${base}`]);
  expect(result.stderr).not.toContain("error");
  expect(result.code).toBe(0);
  return result.stdout.split("\n").filter((line) => line.length > 0);
};

const testsOf = (...names: string[]): readonly string[] =>
  [...names.map((name) => `packages/${name}/test/${name}.test.ts`), "test/app.test.ts"].sort();

test("--affected sees committed, staged, unstaged, untracked, deleted and non-ASCII changes", async () => {
  const { root, base } = await affectedRepo();
  const reset = (): void => {
    gitIn(root, "reset", "-q", "--hard", base);
    gitIn(root, "clean", "-q", "-f", "-d");
  };
  const edit = (name: string): Promise<number> =>
    Bun.write(join(root, "packages", name, "src", `${name}.ts`), `export const ${name} = 2;\n`);

  await edit("a");
  gitIn(root, "commit", "-q", "-a", "-m", "committed");
  expect(listAffected(root, base)).toEqual(testsOf("a"));
  reset();

  await edit("b");
  gitIn(root, "add", "-A");
  expect(listAffected(root, base)).toEqual(testsOf("b"));
  reset();

  await edit("c");
  expect(listAffected(root, base)).toEqual(testsOf("c"));
  reset();

  await Bun.write(join(root, "packages", "a", "src", "new.ts"), "export const fresh = 1;\n");
  expect(listAffected(root, base)).toEqual(testsOf("a"));
  reset();

  gitIn(root, "rm", "-q", "packages/b/src/b.ts");
  gitIn(root, "commit", "-q", "-m", "deleted");
  expect(listAffected(root, base)).toEqual(testsOf("b"));
  reset();

  // Not quoted into an octal string that would belong to no workspace and select everything.
  await Bun.write(join(root, "packages", "c", "src", "é.ts"), "export const accent = 1;\n");
  expect(listAffected(root, base)).toEqual(testsOf("c"));
  reset();

  await Bun.write(join(root, "docs", "guide.md"), "# prose\n");
  expect(listAffected(root, base)).toEqual([]);
});

test("--affected: a script nothing names selects nothing, and one that is named selects everything", async () => {
  const { root, base } = await affectedRepo();
  const everything = testsOf("a", "b", "c");

  // A standalone tool: no test, script, manifest or workflow mentions it.
  await Bun.write(join(root, "scripts", "lone-probe.ts"), "console.log(1);\n");
  const lone = runner(root, ["--list", "unit", `--affected=${base}`]);
  expect(lone.code).toBe(0);
  expect(lines(lone.stdout)).toEqual([]);
  expect(lone.stderr).toContain("scripts/lone-probe.ts selects nothing");
  // Prose that mentions it does not name it.
  await Bun.write(join(root, "docs", "tools.md"), "Run `bun scripts/lone-probe.ts`.\n");
  await Bun.write(join(root, "README.md"), "lone-probe\n");
  expect(listAffected(root, base)).toEqual([]);
  // Beside a workspace change, only the workspace selects.
  await Bun.write(join(root, "packages", "a", "src", "a.ts"), "export const a = 2;\n");
  expect(listAffected(root, base)).toEqual(testsOf("a"));

  // Named anywhere else — here a test that would spawn it — it selects everything, as before.
  await Bun.write(
    join(root, "packages", "b", "test", "b.test.ts"),
    'test("t", () => { Bun.spawnSync(["bun", "scripts/lone-probe.ts"]); });\n',
  );
  expect(listAffected(root, base)).toEqual(everything);
  gitIn(root, "checkout", "-q", "--", "packages/b/test/b.test.ts");

  // So does a file under scripts/ that is not a script, and a deleted script something still names.
  await Bun.write(join(root, "scripts", "timings.json"), "{}\n");
  expect(listAffected(root, base)).toEqual(everything);
});

test("only a .ts file under scripts/ can be a standalone script", () => {
  const changed = ["scripts/a.ts", "scripts/bench/b.ts", "scripts/c.json", "packages/a/src/a.ts", "bun.lock"];
  expect(standaloneScripts(changed, () => false)).toEqual(["scripts/a.ts", "scripts/bench/b.ts"]);
  expect(standaloneScripts(changed, (script) => script === "scripts/a.ts")).toEqual(["scripts/bench/b.ts"]);
});

test("--affected counts both sides of a rename across workspaces", async () => {
  const { root, base } = await affectedRepo();
  gitIn(root, "mv", "packages/a/src/a.ts", "packages/b/src/moved.ts");
  gitIn(root, "commit", "-q", "-m", "moved");
  expect(listAffected(root, base)).toEqual(testsOf("a", "b"));
});

test("an empty selection passes without building or starting bun test", async () => {
  const { root, base } = await affectedRepo();
  await Bun.write(join(root, "README.md"), "# prose\n");
  const result = runner(root, ["unit", `--affected=${base}`]);
  expect(result.code).toBe(0);
  expect(result.stderr).toContain("affected: nothing");
  // The build's own marker (apps/web/src/node/build.ts): the runner does not echo its commands.
  expect(result.stdout + result.stderr).not.toContain("web: built");
  expect(result.stdout + result.stderr).not.toContain("bun test v");
  // The last line is the result here too: a CI shard that selects nothing ends like any other.
  expect(lines(result.stdout).at(-1)).toBe("scripts/test-run.ts: passed (no test files selected)");
  expect(resultIn(root)).toBe("passed (no test files selected)");
});

/** The result file's line in `root`, without the run's token. */
const resultIn = (root: string): string =>
  readFileSync(join(root, RESULT_FILE), "utf8").trimEnd().replace(/^\S+ /, "");

/** A repository the runner can run whole: set up, with a web bundle so it builds none. */
const runnableRepo = async (
  testFile: string,
): Promise<{ readonly root: string; readonly env: Readonly<Record<string, string>> }> => {
  const { root } = await affectedRepo();
  mkdirSync(join(root, "node_modules"), { recursive: true });
  await Bun.write(join(root, "dist", "index.html"), "<!doctype html>");
  await Bun.write(join(root, "test", "app.test.ts"), testFile);
  return { root, env: { CORVI_WEB_DIST: join(root, "dist") } };
};

test("a run leaves its result in a file: passed or failed, with each pass's counts", async () => {
  const { root, env } = await runnableRepo(
    'import { expect, test } from "bun:test";\ntest("one", () => {});\n' +
      'test.skip("two", () => {});\ntest("three", () => expect(process.env.BREAK).toBeUndefined());\n',
  );
  // Three workspaces with a test each, and the two here that run.
  expect(runner(root, ["unit"], env).code).toBe(0);
  expect(resultIn(root)).toBe("passed: unit 5 passed, 1 skipped");
  expect(runner(root, ["unit"], { ...env, BREAK: "1" }).code).toBe(1);
  expect(resultIn(root)).toBe("FAILED (exit 1): unit 1 failed, 4 passed, 1 skipped");
  // A pattern that names no test is a failed run with nothing counted as failed.
  expect(runner(root, ["unit", "-t", "no such test"], env).code).toBe(1);
  expect(resultIn(root)).toStartWith("FAILED (exit 1): unit ");
  expect(resultIn(root)).toEndWith("exit 1");
}, 60_000);

test("a run says it is running from the start, and that it did not finish when it is interrupted", async () => {
  const { root, env } = await runnableRepo(
    'import { test } from "bun:test";\nimport { writeFileSync } from "node:fs";\n' +
      'test("hangs", async () => { writeFileSync("started", ""); await new Promise(() => setInterval(() => {}, 1000)); });\n',
  );
  await Bun.write(join(root, RESULT_FILE), "0.0 passed: unit 5 passed\n");
  const inner: Record<string, string | undefined> = { ...process.env, ...env };
  delete inner.CORVI_TEST_RUN;
  const run = Bun.spawn(["bun", RUNNER, "unit"], {
    cwd: root,
    env: inner,
    stdout: "ignore",
    stderr: "ignore",
  });
  await waitFor("the hanging test to start", async () => existsSync(join(root, "started")));
  expect(resultIn(root)).toBe("running");
  run.kill("SIGINT");
  await run.exited;
  expect(resultIn(root)).toBe("did not finish");
}, 60_000);

test("a run that stops before its tests says so, and --list leaves the last result alone", async () => {
  const { root, env } = await runnableRepo('import { test } from "bun:test";\ntest("one", () => {});\n');
  const before = "0.0 passed: unit 5 passed\n";
  await Bun.write(join(root, RESULT_FILE), before);
  expect(runner(root, ["--list", "unit"], env).code).toBe(0);
  expect(readFileSync(join(root, RESULT_FILE), "utf8")).toBe(before);
  // Refused for its arguments, before anything is set up for the run.
  expect(runner(root, ["unit", "--repeat=none"], env).code).toBe(2);
  expect(resultIn(root)).toBe("did not start (exit 2)");
  // Stopped later, with the run's cleanup in place: this repository has no e2e files.
  await Bun.write(join(root, RESULT_FILE), before);
  expect(runner(root, ["e2e"], env).code).toBe(3);
  expect(resultIn(root)).toBe("did not start (exit 3)");
}, 60_000);

test("a runner started by a run's own test leaves that run's result alone", async () => {
  const { root, env } = await runnableRepo('import { test } from "bun:test";\ntest("one", () => {});\n');
  await Bun.write(join(root, RESULT_FILE), "1.1 running\n");
  expect(runner(root, ["unit"], { ...env, CORVI_TEST_RESULT_ROOT: root }).code).toBe(0);
  expect(readFileSync(join(root, RESULT_FILE), "utf8")).toBe("1.1 running\n");
}, 60_000);

test("a result line names each pass, with its counts or the exit code that says more", () => {
  expect(
    countsOf('<testsuites name="bun test" tests="9" assertions="2" failures="2" skipped="3" time="1">'),
  ).toEqual({ passed: 4, failed: 2, skipped: 3 });
  expect(countsOf("")).toBeUndefined();
  const unit = { name: "unit", code: 0, counts: { passed: 4, failed: 0, skipped: 0 } } as const;
  expect(resultLine("passed", [unit])).toBe("passed: unit 4 passed");
  expect(
    resultLine("FAILED (exit 1)", [
      unit,
      { name: "browser", code: 1, counts: { passed: 4, failed: 2, skipped: 3 } },
    ]),
  ).toBe("FAILED (exit 1): unit 4 passed; browser 2 failed, 4 passed, 3 skipped");
  expect(resultLine("FAILED (exit 3)", [{ name: "unit", code: 3, counts: undefined }])).toBe(
    "FAILED (exit 3): unit exit 3",
  );
});

test("--affected refuses a file filter, and a base git cannot resolve is an error", async () => {
  const { root } = await affectedRepo();
  const filtered = runner(root, ["unit", "--affected", "test/app.test.ts"]);
  expect(filtered.code).toBe(2);
  expect(filtered.stderr).toContain("drop the file filter");
  const unknown = runner(root, ["--list", "unit", "--affected=no-such-ref"]);
  expect(unknown.code).not.toBe(0);
  expect(unknown.stderr).toContain("git merge-base");
  expect(unknown.stdout).toBe("");
});

test("the runner refuses to start outside the repository root, where it would select wrongly", async () => {
  const { root, base } = await affectedRepo();
  await Bun.write(join(root, "packages", "a", "src", "a.ts"), "export const a = 2;\n");
  // A workspace has a package.json of its own; the other directories have none.
  for (const dir of ["packages/a", "packages", "test"]) {
    for (const args of [["--list", "unit"], ["--list", "unit", `--affected=${base}`], ["unit"]]) {
      const refused = runner(join(root, dir), args);
      expect({ dir, args, code: refused.code, stdout: refused.stdout }).toEqual({
        dir,
        args,
        code: 2,
        stdout: "",
      });
      expect(refused.stderr).toContain(
        `is not the repository root; run it from ${dirname(dirname(RUNNER))}\n`,
      );
    }
  }
  expect(listAffected(root, base)).toEqual(testsOf("a"));
});

test("a workspace nested in another's directory owns its own files", () => {
  const workspaces: readonly Workspace[] = [
    { name: "@x/web", dir: "apps/web", imports: [], runtime: {} },
    { name: "@x/tools", dir: "apps/web/tools", imports: [], runtime: {} },
  ];
  expect(workspaceOf("apps/web/tools/src/a.ts", workspaces)?.name).toBe("@x/tools");
  expect(workspaceOf("apps/web/src/a.ts", workspaces)?.name).toBe("@x/web");
  expect(workspaceOf("apps/webby/src/a.ts", workspaces)).toBeUndefined();
});

test("--shard is the runner's flag, not Bun's, and a malformed shard is refused", () => {
  expect(shardOf([])).toEqual({ index: 1, count: 1 });
  expect(shardOf(["--shard=2/3"])).toEqual({ index: 2, count: 3 });
  for (const bad of ["--shard=0/2", "--shard=3/2", "--shard=1/0", "--shard=a/2", "--shard=1", "--shard="]) {
    expect(shardOf([bad])).toBeUndefined();
  }
  expect(withoutShard(["-t", "a name", "--shard=1/2"])).toEqual(["-t", "a name"]);
});

test("--record-timings is the runner's flag: Bun reads and writes that file alone", () => {
  expect(recordTimingsOf([])).toEqual({ path: undefined });
  expect(recordTimingsOf(["--record-timings=/tmp/t.json"])).toEqual({ path: "/tmp/t.json" });
  expect(recordTimingsOf(["--record-timings"])).toBeUndefined();
  expect(recordTimingsOf(["--record-timings="])).toBeUndefined();
  expect(withoutRecordTimings(["-t", "a name", "--record-timings=/tmp/t.json"])).toEqual(["-t", "a name"]);
  // Without it the committed file is only read; with it, the committed file is not read at all,
  // so the recording holds what was measured and not a copy of everything else.
  expect(timingsArgs(undefined)).toEqual(["--timings=scripts/timings.json"]);
  expect(timingsArgs("/tmp/t.json")).toEqual(["--timings=/tmp/t.json", "--update-timings"]);
});

test("shards split the files by recorded time, each file in exactly one", () => {
  const files = ["a", "b", "c", "d", "e", "f"];
  const durations = { a: 100, b: 60, c: 50, d: 10, e: 5 };
  const one = shardFiles(files, { index: 1, count: 2 }, durations);
  const two = shardFiles(files, { index: 2, count: 2 }, durations);
  expect([...one, ...two].sort()).toEqual(files);
  expect(one.filter((file) => two.includes(file))).toEqual([]);
  // Longest first onto the lighter shard: a (100) | b (60), c (50), d (10); e and the unknown f
  // (the median, 50) fill in. The input's order is kept within a shard.
  const total = (shard: readonly string[]): number =>
    shard.reduce((sum, file) => sum + (durations[file as keyof typeof durations] ?? 50), 0);
  expect(Math.abs(total(one) - total(two))).toBeLessThanOrEqual(50);
  expect(one).toEqual([...one].sort());
  // The same input always splits the same way, so --list and the run agree.
  expect(shardFiles(files, { index: 1, count: 2 }, durations)).toEqual(one);
  expect(shardFiles(files, { index: 1, count: 1 }, durations)).toEqual(files);
});

test("a shard is refused on a mode that spans groups, and when it is malformed", () => {
  expect(shardProblem(["--shard=1/2"], "e2e-rest")).toBeUndefined();
  expect(shardProblem([], "e2e")).toBeUndefined();
  expect(shardProblem(["--shard=1/1"], "all")).toBeUndefined();
  expect(shardProblem(["--shard=1/2"], "e2e")).toContain("spans groups");
  expect(shardProblem(["--shard=1/2"], "all")).toContain("spans groups");
  expect(shardProblem(["--shard", "1/2"], "e2e-rest")).toContain("--shard=<index>/<count>");
});

test("a time that is not a positive number counts as unknown, and no file is ever dropped", () => {
  const files = ["a", "b", "c", "d"];
  const timings: readonly Readonly<Record<string, number>>[] = [
    { a: 0, b: 0, c: 0, d: 0 },
    { a: Number.NaN, b: -5, c: Infinity },
    {},
  ];
  for (const durations of timings) {
    const one = shardFiles(files, { index: 1, count: 2 }, durations);
    const two = shardFiles(files, { index: 2, count: 2 }, durations);
    expect([...one, ...two].sort()).toEqual(files);
    // Equal (or unknown) times still spread the files evenly.
    expect(one).toHaveLength(2);
  }
});

test("the runner lists a shard, and refuses a shard it cannot honour before building", () => {
  const all = runner(process.cwd(), ["--list", "e2e-rest"]);
  expect(all.code).toBe(0);
  const shards = [1, 2].map((index) => runner(process.cwd(), ["--list", "e2e-rest", `--shard=${index}/2`]));
  for (const shard of shards) expect(shard.code).toBe(0);
  expect(shards.flatMap((shard) => lines(shard.stdout)).sort()).toEqual(lines(all.stdout).sort());

  for (const args of [
    ["--list", "e2e", "--shard=1/2"],
    ["--list", "all", "--shard=1/2"],
    ["--list", "e2e-rest", "--shard", "1/2"],
    ["--list", "e2e-rest", "--shard=3/2"],
    ["e2e", "--shard=1/2"],
    ["e2e-rest", "--shard=1/2", "tests/integration/e2e/pages.test.ts"],
  ]) {
    const refused = runner(process.cwd(), args);
    expect({ args, code: refused.code }).toEqual({ args, code: 2 });
    expect(refused.stderr).toContain("scripts/test-run.ts: --");
  }
});

test("the runner's shards balance by the file CORVI_TEST_TIMINGS names, if it names one", async () => {
  const dir = await testTempDir("shard-timings");
  try {
    const rest = discoverGroups().e2eRest;
    const heavy = rest[0] ?? "";
    // One file outweighing all the others together: it is a shard on its own, and the rest is the
    // other. (The others need a time too: an unknown file counts as the median.)
    const timings = join(dir, "timings.json");
    const files = Object.fromEntries(rest.map((file) => [file, file === heavy ? 1e9 : 1]));
    writeFileSync(timings, JSON.stringify({ version: 1, files }));
    const shard = (index: number, env: Record<string, string>): string[] =>
      lines(runner(process.cwd(), ["--list", "e2e-rest", `--shard=${index}/2`], env).stdout);
    expect(shard(1, { CORVI_TEST_TIMINGS: timings })).toEqual([heavy]);
    expect(shard(2, { CORVI_TEST_TIMINGS: timings })).toHaveLength(rest.length - 1);
    // A missing or unreadable file is no times at all: the shards still cover the group.
    for (const bad of [join(dir, "missing.json"), join(dir, "garbage.json")]) {
      writeFileSync(join(dir, "garbage.json"), "not json");
      const both = [...shard(1, { CORVI_TEST_TIMINGS: bad }), ...shard(2, { CORVI_TEST_TIMINGS: bad })];
      expect(both.sort()).toEqual([...rest].sort());
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the runner refuses a browser file without Chromium before the web build, naming the setup", async () => {
  // Playwright looks for its browsers where PLAYWRIGHT_BROWSERS_PATH says: an empty directory is a
  // machine that never ran `bunx playwright install chromium`.
  const browsers = await testTempDir("no-browsers");
  try {
    const refused = runner(process.cwd(), ["all", "packages/ui-corvi/test/repoBrowser.page.test.ts"], {
      PLAYWRIGHT_BROWSERS_PATH: browsers,
    });
    expect(refused.code).toBe(5);
    expect(refused.stderr).toContain("this checkout is not set up");
    expect(refused.stderr).toContain(
      "Playwright's Chromium is not installed (1 selected browser test file needs it)",
    );
    expect(refused.stderr).toContain("bun run setup");
    // Refused before anything ran: no web build, no test.
    expect(refused.stdout + refused.stderr).not.toContain("web: built");
    expect(refused.stdout + refused.stderr).not.toContain(" pass");
  } finally {
    rmSync(browsers, { recursive: true, force: true });
  }
});

test("the runner refuses a malformed --record-timings, and --list takes none", () => {
  for (const args of [
    ["unit", "--record-timings"],
    ["unit", "--record-timings="],
    ["--list", "unit", "--record-timings=/tmp/t.json"],
  ]) {
    const refused = runner(process.cwd(), args);
    expect({ args, code: refused.code }).toEqual({ args, code: 2 });
  }
});

test("the e2e-rest group's shards cover it exactly", () => {
  const rest = discoverGroups().e2eRest;
  const shards = [1, 2].map((index) => shardFiles(rest, { index, count: 2 }, {}));
  expect(shards.flat().sort()).toEqual([...rest].sort());
});

test("the default test timeout is scaled like a wait deadline: by CORVI_TEST_WAIT_SCALE and the load", () => {
  const previous = process.env.CORVI_TEST_WAIT_SCALE;
  const timeoutOf = (parallel: boolean): number => {
    const args = testArgs(["a.test.ts"], [], parallel, []);
    return Number(args[args.indexOf("--timeout") + 1]);
  };
  try {
    process.env.CORVI_TEST_WAIT_SCALE = "3";
    // The load factor is between 1 and 4.
    // The unit pass's default is the browser passes': above the 30s default wait, so a wait that
    // runs out reports itself before Bun cuts the test off.
    expect(timeoutOf(true)).toBeGreaterThanOrEqual(135_000);
    expect(timeoutOf(true)).toBeLessThanOrEqual(540_000);
    expect(timeoutOf(false)).toBeGreaterThanOrEqual(135_000);
    expect(timeoutOf(false)).toBeLessThanOrEqual(540_000);
  } finally {
    if (previous === undefined) delete process.env.CORVI_TEST_WAIT_SCALE;
    else process.env.CORVI_TEST_WAIT_SCALE = previous;
  }
});

/** `testArgs` as a run with `CORVI_TEST_SERIAL` set to `serial` builds them. */
const argsWithSerial = (
  serial: string | undefined,
  files: readonly string[],
  parallel: boolean,
): Promise<string[]> => withEnv({ CORVI_TEST_SERIAL: serial }, () => testArgs(files, [], parallel, []));

test("the unit pass isolates its files across workers and in one process; the browser passes do neither", async () => {
  const flagsOf = async (serial: string | undefined, parallel: boolean): Promise<readonly string[]> =>
    (await argsWithSerial(serial, ["a.test.ts"], parallel)).filter((arg) =>
      ["--parallel", "--isolate"].includes(arg),
    );
  // `--parallel` implies `--isolate`.
  expect(await flagsOf(undefined, true)).toEqual(["--parallel"]);
  expect(await flagsOf("1", true)).toEqual(["--isolate"]);
  expect(await flagsOf(undefined, false)).toEqual([]);
  expect(await flagsOf("1", false)).toEqual([]);
});

test("two unit files may mock the same module with different exports, in one process too", async () => {
  const dir = await testTempDir("serial-mocks");
  try {
    const write = (path: string, text: string): void => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    write("package.json", JSON.stringify({ name: "serial-mocks" }));
    write("node_modules/host/package.json", JSON.stringify({ name: "host", main: "index.js" }));
    write("node_modules/host/index.js", 'module.exports = "/path/to/binary";\n');
    for (const name of ["first", "second"]) {
      write(`${name}.ts`, `import { ${name} } from "host";\nexport const value = ${name};\n`);
      write(
        `${name}.test.ts`,
        [
          'import { expect, mock, test } from "bun:test";',
          `mock.module("host", () => ({ ${name}: "${name}" }));`,
          `const { value } = await import("./${name}.ts");`,
          `test("${name}", () => expect(value).toBe("${name}"));`,
        ].join("\n"),
      );
    }
    for (const serial of [undefined, "1"]) {
      const args = await argsWithSerial(serial, ["./first.test.ts", "./second.test.ts"], true);
      const run = Bun.spawnSync(args, { cwd: dir, env: process.env });
      const output = run.stderr.toString();
      expect({ serial, code: run.exitCode, output }).toEqual({
        serial,
        code: 0,
        output: expect.stringContaining("2 pass"),
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only a browser test, or a missing bundle, builds the web bundle first", () => {
  const groups = {
    unit: ["a.test.ts"],
    e2eTerminal: [],
    e2eRest: ["b.page.test.ts"],
    e2e: ["b.page.test.ts"],
  };
  expect(webBuildNeeded(["a.test.ts"], groups, true)).toBe(false);
  expect(webBuildNeeded(["a.test.ts"], groups, false)).toBe(true);
  expect(webBuildNeeded(["a.test.ts", "b.page.test.ts"], groups, true)).toBe(true);
});
