import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  checksOfRun,
  newestRuns,
  reasonsIn,
  verdictOf,
  type Check,
  type RawRun,
} from "../../../scripts/ci-watch.ts";
import { testTempDir } from "@corvi/test-support/temp";

const check = (over: Partial<Check> = {}): Check => ({
  name: "test",
  status: "completed",
  conclusion: "success",
  url: "https://example.com/job",
  ...over,
});
const queued = check({ name: "test-macos", status: "queued", conclusion: null });

test("one failed job decides it while another has not started", () => {
  const verdict = verdictOf([check(), check({ name: "e2e", conclusion: "failure" }), queued], false);
  expect(verdict.state).toBe("failed");
  expect(verdict.failures.map(({ check: failed, reason }) => [failed.name, reason])).toEqual([
    ["e2e", "failure"],
  ]);
  expect(verdict.running).toEqual([queued]);
});

test("a job has failed from its first failed step, while it still cleans up", () => {
  const steps = [
    { name: "install", conclusion: "success" },
    { name: "run the tests", conclusion: "failure" },
    { name: "upload", conclusion: null },
  ];
  const verdict = verdictOf([check({ status: "in_progress", conclusion: null, steps })], false);
  expect(verdict.failures.map(({ reason }) => reason)).toEqual(["step failed: run the tests"]);
});

test.each(["cancelled", "timed_out", "startup_failure", "action_required"])(
  "a job that ended %s failed",
  (conclusion) => {
    expect(verdictOf([check({ conclusion })], true).state).toBe("failed");
  },
);

test("a failed step that its job may ignore does not fail a green job", () => {
  const steps = [{ name: "optional", conclusion: "failure" }];
  expect(verdictOf([check({ steps })], true).state).toBe("passed");
});

test("a job that failed at a step is not also one that is not waited for", () => {
  const steps = [{ name: "run the tests", conclusion: "failure" }];
  const failing = check({ status: "in_progress", conclusion: null, steps });
  expect(verdictOf([failing, queued], false).running).toEqual([queued]);
});

const workflow = (over: Partial<RawRun> = {}): RawRun => ({
  id: 1,
  name: "CI",
  status: "completed",
  conclusion: "success",
  html_url: "https://example.com/run",
  workflow_id: 10,
  event: "pull_request",
  ...over,
});
const job = {
  id: 7,
  name: "e2e",
  status: "completed",
  conclusion: "success",
  html_url: "https://example.com/7",
};

test.each(["failure", "startup_failure"])(
  "a workflow that ended in %s without a job failed",
  (conclusion) => {
    const checks = [check({ name: "CodeQL" }), ...checksOfRun(workflow({ conclusion }), [])];
    expect(verdictOf(checks, true).failures.map(({ check: failed }) => failed.name)).toEqual(["CI"]);
  },
);

test("a failed workflow is named only when none of its jobs says why", () => {
  const names = (conclusion: string): readonly string[] =>
    checksOfRun(workflow({ conclusion: "failure" }), [{ ...job, conclusion }]).map(({ name }) => name);
  expect(names("failure")).toEqual(["e2e"]);
  expect(names("success")).toEqual(["e2e", "CI"]);
});

const noRunner = { ...job, id: 9, name: "test-macos", conclusion: "cancelled", steps: [] };

test("a job that got no runner speaks for its workflow, which GitHub calls failed", () => {
  const checks = checksOfRun(workflow({ conclusion: "failure" }), [job, noRunner]);
  expect(checks.map(({ name }) => name)).toEqual(["e2e", "test-macos"]);
  const verdict = verdictOf(checks, true);
  expect([verdict.state, verdict.notStarted.map(({ name }) => name)]).toEqual([
    "not-started",
    ["test-macos"],
  ]);
  // The others can still fail, and that is what counts then.
  expect(verdictOf([...checks, queued], false).state).toBe("running");
  expect(verdictOf([...checks, check({ conclusion: "failure" })], true).state).toBe("failed");
});

test("a workflow that has no jobs yet is running", () => {
  const checks = checksOfRun(workflow({ status: "queued", conclusion: null }), []);
  expect(verdictOf(checks, false).state).toBe("running");
});

test("a newer run of a workflow replaces the one before it, per event", () => {
  const runs = [
    workflow({ id: 1, conclusion: "cancelled" }),
    workflow({ id: 3 }),
    workflow({ id: 2, conclusion: "failure" }),
    workflow({ id: 4, event: "push" }),
    workflow({ id: 5, workflow_id: 11 }),
  ];
  expect(newestRuns(runs).map(({ id }) => id)).toEqual([3, 4, 5]);
});

test("skipped and neutral checks pass, and only when every workflow is over", () => {
  const checks = [check(), check({ conclusion: "skipped" }), check({ conclusion: "neutral" })];
  expect(verdictOf(checks, true).state).toBe("passed");
  // A job that needs another one is not listed before that one ends.
  expect(verdictOf(checks, false).state).toBe("running");
  expect(verdictOf([...checks, queued], true).state).toBe("running");
});

test("a commit without checks has not passed", () => {
  expect(verdictOf([], false).state).toBe("none");
});

test("a log's failed tests are named, and not one that passed on a later attempt", () => {
  const log = [
    "2026-12-27T17:42:38.0Z ##[group]tests/a.test.ts:",
    "2026-12-27T17:42:38.1Z \u001b[31m(fail)\u001b[0m stays broken [8.05ms]",
    "2026-12-27T17:42:38.1Z (fail) stays broken (attempt 2) [8.05ms]",
    "2026-12-27T17:42:38.2Z (fail) recovers [8.05ms]",
    "2026-12-27T17:42:38.3Z (pass) recovers (attempt 2) [8.05ms]",
    "2026-12-27T17:42:39.0Z ##[error]Process completed with exit code 1.",
  ].join("\r\n");
  expect(reasonsIn(log)).toEqual(["tests/a.test.ts: stays broken"]);
});

test("a log without failed tests gives its error lines", () => {
  expect(reasonsIn("2026-12-27T17:42:39.0Z ##[error]Process completed with exit code 1.\n")).toEqual([
    "Process completed with exit code 1.",
  ]);
});

let root = "";

/** A `gh` that knows one workflow run, with `$RUN_STATUS` and `$JOBS`. */
const GH = `#!/bin/sh
case "$*" in
  *"actions/runs?"*) echo '[{"workflow_runs":[]},{"workflow_runs":[{"id":1,"workflow_id":1,"event":"push","status":"'"$RUN_STATUS"'","conclusion":"success"}]}]' ;;
  *"actions/runs/1/jobs"*) echo "$JOBS" ;;
  *"check-runs"*) echo '[{"check_runs":[{"id":2,"name":"other","status":"completed","conclusion":"success","app":null},{"id":3,"name":"linter","status":"completed","conclusion":"'"$LINTER"'","html_url":"https://github.com/a/b/runs/3","app":{"slug":"github-actions"}},{"id":4,"name":"told by its run","status":"completed","conclusion":"failure","html_url":"https://github.com/a/b/actions/runs/1/job/4","app":{"slug":"github-actions"}}]}]' ;;
  *"actions/jobs/7/logs"*) printf '##[group]tests/a.test.ts:\\n(fail) stays broken [8.05ms]\\n' ;;
  "pr view 286 "*) echo 0123456789abcdef ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`;

beforeAll(async () => {
  root = await testTempDir("ci-watch");
  await writeFile(join(root, "gh"), GH);
  await chmod(join(root, "gh"), 0o755);
});

afterAll(async () => {
  if (root !== "") await rm(root, { recursive: true, force: true });
});

const watch = async (
  args: readonly string[],
  runStatus: string,
  jobs: readonly object[],
  linter = "success",
): Promise<{ readonly code: number; readonly output: string }> => {
  const child = Bun.spawn([process.execPath, resolve("scripts/ci-watch.ts"), ...args], {
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH ?? ""}`,
      RUN_STATUS: runStatus,
      LINTER: linter,
      // A page per job.
      JOBS: JSON.stringify(jobs.map((one) => ({ jobs: [one] }))),
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  const output = await new Response(child.stdout).text();
  return { code: await child.exited, output };
};

test("the command ends with 1 and the failed test while a job is still queued", async () => {
  const job = {
    id: 7,
    name: "e2e",
    status: "completed",
    conclusion: "failure",
    steps: [{ name: "run", conclusion: "success" }],
    html_url: "https://example.com/7",
  };
  const waiting = {
    id: 8,
    name: "test-macos",
    status: "queued",
    conclusion: null,
    html_url: "https://example.com/8",
  };
  expect(await watch(["286"], "in_progress", [job, waiting])).toEqual({
    code: 1,
    output: [
      "CI of 01234567",
      "FAILED  e2e (failure)",
      "  https://example.com/7",
      "not waited for: test-macos",
      "",
      "e2e:",
      "  tests/a.test.ts: stays broken",
      "",
    ].join("\n"),
  });
});

test("a job that got no runner is not known, and is said with how to start it again", async () => {
  expect(await watch(["286"], "completed", [job, noRunner])).toEqual({
    code: 2,
    output: [
      "CI of 01234567",
      "NOT STARTED  test-macos (it never got a runner, so it tested nothing)",
      "  https://example.com/7",
      "  again: gh run rerun --job 9",
      "",
    ].join("\n"),
  });
});

test("the command ends with 0 once everything passed", async () => {
  const job = {
    id: 7,
    name: "e2e",
    status: "completed",
    conclusion: "success",
    html_url: "https://example.com/7",
  };
  expect(await watch(["286"], "completed", [job])).toEqual({ code: 0, output: "CI of 01234567\npassed\n" });
});

test("a check that a workflow made itself counts, though no run tells of it", async () => {
  const told = await watch(["286"], "completed", [job], "failure");
  expect([told.code, told.output.includes("FAILED  linter (failure)")]).toEqual([1, true]);
});

test("an argument it does not know ends with 2", async () => {
  expect((await watch(["--timeout=soon"], "completed", [])).code).toBe(2);
});
