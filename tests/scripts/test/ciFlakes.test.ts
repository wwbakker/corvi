import { test, expect } from "bun:test";
import { firstOf, parseTestLog, summarize, type RunInfo } from "../../../scripts/ci-flakes.ts";

/**
 * The flake report reads Bun's retry marker, which is the only trace a recovered flake leaves:
 * the run is green, so the conclusion says nothing. These pin the parsing and the grouping, so a
 * change in the log format fails here instead of quietly reporting "no flakes".
 */

const run = (over: Partial<RunInfo> = {}): RunInfo => ({
  id: 1,
  workflow: "CI",
  attempt: 1,
  conclusion: "success",
  createdAt: "2026-09-18T12:00:00Z",
  branch: "main",
  title: "a change",
  ...over,
});

const logOf = (...lines: readonly string[]): string => lines.join("\n");

test("a pass on attempt 2 is a retried flake, not a failure", () => {
  const events = parseTestLog(
    logOf(
      "e2e\tUNKNOWN STEP\t2026-09-18T12:00:00.0000000Z ##[group]test/pages.test.ts:",
      "e2e\tUNKNOWN STEP\t2026-09-18T12:00:01.0000000Z (fail) the dashboard fills the window [12.00ms]",
      "e2e\tUNKNOWN STEP\t2026-09-18T12:00:02.0000000Z (pass) the dashboard fills the window (attempt 2) [10.00ms]",
    ),
  );
  expect(events).toEqual([
    { file: "test/pages.test.ts", name: "the dashboard fills the window", outcome: "fail", attempt: 1 },
    {
      file: "test/pages.test.ts",
      name: "the dashboard fills the window",
      outcome: "pass",
      attempt: 2,
    },
  ]);

  const report = summarize([{ run: run(), events }]);
  expect(report.failed).toEqual([]);
  expect(report.retried).toEqual([
    { file: "test/pages.test.ts", name: "the dashboard fills the window", count: 1, runIds: [1] },
  ]);
});

test("each job of a run has its own summary, and the failures of all of them count", () => {
  const events = parseTestLog(
    logOf(
      "test (window)\tbun run test\t2026-12-30T12:00:00.0000000Z ##[group]apps/window/test/window.test.ts:",
      "test (window)\tbun run test\t2026-12-30T12:00:01.0000000Z (fail) the first [12.00ms]",
      "test (window)\tbun run test\t2026-12-30T12:00:02.0000000Z 1 tests failed:",
      "test (window)\tbun run test\t2026-12-30T12:00:02.0000000Z (fail) the first [12.00ms]",
      "test (rest)\tbun run test\t2026-12-30T12:00:00.0000000Z ##[group]tests/server/test/base.test.ts:",
      "test (rest)\tbun run test\t2026-12-30T12:00:01.0000000Z (fail) the second [12.00ms]",
      "test (rest)\tbun run test\t2026-12-30T12:00:02.0000000Z 1 tests failed:",
      "test (rest)\tbun run test\t2026-12-30T12:00:02.0000000Z (fail) the second [12.00ms]",
    ),
  );
  expect(events.map(({ file, name }) => [file, name])).toEqual([
    ["apps/window/test/window.test.ts", "the first"],
    ["tests/server/test/base.test.ts", "the second"],
  ]);
});

test("a tab in what a test prints is not another job", () => {
  const events = parseTestLog(
    logOf(
      "2026-12-30T12:00:00.0000000Z ##[group]tests/server/test/base.test.ts:",
      "2026-12-30T12:00:01.0000000Z a\tb",
      "2026-12-30T12:00:02.0000000Z (fail) the second [12.00ms]",
    ),
  );
  expect(events.map(({ file }) => file)).toEqual(["tests/server/test/base.test.ts"]);
});

test("a test that failed every attempt is a final failure", () => {
  const events = parseTestLog(
    logOf(
      "##[group]test/terminal.test.ts:",
      "(fail) opening the context menu clears the link tooltip (attempt 3) [952.59ms]",
    ),
  );
  const report = summarize([{ run: run({ id: 7, conclusion: "failure" }), events }]);
  expect(report.red.map((entry) => entry.id)).toEqual([7]);
  expect(report.failed).toEqual([
    {
      file: "test/terminal.test.ts",
      name: "opening the context menu clears the link tooltip",
      count: 1,
      runIds: [7],
    },
  ]);
});

test("a run that failed because a job got no runner is not red", () => {
  const passed = { status: "completed", conclusion: "success", steps: [] };
  const noRunner = { status: "completed", conclusion: "cancelled", steps: [] };
  const failed = { ...noRunner, conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] };
  const report = summarize(
    [[passed, noRunner], [noRunner, failed], [passed], []].map((jobs, id) => ({
      run: run({ id, conclusion: "failure" }),
      events: [],
      jobs,
    })),
  );
  expect(report.notStarted.map(({ id }) => id)).toEqual([0]);
  expect(report.red.map(({ id }) => id)).toEqual([1, 2, 3]);
});

test("as many runs as were asked for are read, and none is looked at after those", () => {
  const seen: number[] = [];
  const isOdd = (one: number): boolean => {
    seen.push(one);
    return one % 2 === 1;
  };
  expect(firstOf([2, 1, 4, 3, 5], 2, isOdd)).toEqual([1, 3]);
  expect(seen).toEqual([2, 1, 4, 3]);
});

test("the same flake groups across runs, and the summary line is not counted twice", () => {
  const retried = logOf(
    "##[group]test/terminal.test.ts:",
    "(fail) every window's pty is the size the page shows [8.00ms]",
    "(pass) every window's pty is the size the page shows (attempt 2) [4.00ms]",
    "(pass) every window's pty is the size the page shows (attempt 2) [4.00ms]",
  );
  const events = parseTestLog(retried);
  expect(events.filter((event) => event.outcome === "pass")).toHaveLength(1);

  const report = summarize([
    { run: run({ id: 1 }), events },
    { run: run({ id: 2, attempt: 2 }), events },
  ]);
  expect(report.retried).toEqual([
    {
      file: "test/terminal.test.ts",
      name: "every window's pty is the size the page shows",
      count: 2,
      runIds: [1, 2],
    },
  ]);
  expect(report.rerun.map((entry) => entry.id)).toEqual([2]);
});

test("results without a file group still parse, and prose is ignored", () => {
  const events = parseTestLog(
    logOf(
      "the browser shard is skipped: the unit shard failed",
      "(pass) a test whose file header was cut off [1.00ms]",
    ),
  );
  expect(events).toEqual([
    { file: "", name: "a test whose file header was cut off", outcome: "pass", attempt: 1 },
  ]);
});

test("the run's final summary keeps its failures under the file that ran them", () => {
  const events = parseTestLog(
    logOf(
      "##[group]test/pages.test.ts:",
      "(fail) the dashboard fills the window (attempt 3) [9.00ms]",
      "##[endgroup]",
      "##[group]test/other.page.test.ts:",
      "(pass) an unrelated test [1.00ms]",
      "##[endgroup]",
      " 1 tests failed:",
      "(fail) the dashboard fills the window (attempt 3) [9.00ms]",
    ),
  );
  expect(events.filter((event) => event.outcome === "fail")).toEqual([
    { file: "test/pages.test.ts", name: "the dashboard fills the window", outcome: "fail", attempt: 3 },
  ]);
});

test("failures from earlier attempts of a manually re-run workflow are attributed", () => {
  const passed = parseTestLog(
    logOf(
      "##[group]tests/integration/e2e/pages.test.ts:",
      "(pass) a half-filled idea is still there after leaving the wizard [800.00ms]",
    ),
  );
  const earlier = parseTestLog(
    logOf(
      "##[group]tests/integration/e2e/pages.test.ts:",
      "(fail) a half-filled idea is still there after leaving the wizard [30000.00ms]",
    ),
  );
  const report = summarize([
    { run: run({ id: 42, attempt: 2, conclusion: "success" }), events: passed, priorEvents: earlier },
  ]);
  expect(report.rerun.map((entry) => entry.id)).toEqual([42]);
  expect(report.failed).toEqual([
    {
      file: "tests/integration/e2e/pages.test.ts",
      name: "a half-filled idea is still there after leaving the wizard",
      count: 1,
      runIds: [42],
    },
  ]);
});
