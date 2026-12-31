import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chmod, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hasTested, JOB, STEP } from "../../../scripts/macos-due.ts";
import { testTempDir } from "@corvi/test-support/temp";

/** Which commit of main is tested on macOS at night, and when a try counts. */

const job = (conclusion: string | null, tests?: string | null): object => ({
  id: 7,
  name: JOB,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  steps:
    tests === undefined
      ? []
      : [
          { name: "Set up job", conclusion: "success" },
          { name: STEP, conclusion: tests },
        ],
});
const TESTED = job("success", "success");
const NO_RUNNER = job("cancelled");

test.each([
  ["passed", TESTED, true],
  ["failed", job("failure", "failure"), true],
  ["failed after the first tests", job("failure", "success"), true],
  ["got no runner", NO_RUNNER, false],
  ["failed before the tests", job("failure", "skipped"), false],
  ["was cancelled during the tests", job("cancelled", "cancelled"), false],
  ["still runs", job(null, null), false],
  ["is another one", { ...TESTED, name: "due" }, false],
])("a job that %s", (_how, one, isTested) => {
  expect(hasTested(one as Parameters<typeof hasTested>[0])).toBe(isTested);
});

let root = "";

/** A `gh` with one check of the commit (`$CHECK`), whose job is `$JOB`, and one scheduled run today, whose job is `$TODAY`. */
const GH = `#!/bin/sh
case "$*" in
  *"commits/0123456789/check-runs?check_name=${JOB}&filter=all"*) echo "[{\\"check_runs\\":[$CHECK]}]" ;;
  *"actions/jobs/7") echo "$JOB" ;;
  *"actions/workflows/macos.yml/runs?event=schedule&created=$(date -u +%F)&"*) echo '[{"workflow_runs":[{"id":5}]}]' ;;
  *"actions/runs/5/jobs?filter=all"*) echo "[{\\"jobs\\":[$TODAY]}]" ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`;

beforeAll(async () => {
  root = await testTempDir("macos-due");
  await writeFile(join(root, "gh"), GH);
  await chmod(join(root, "gh"), 0o755);
});

afterAll(async () => {
  if (root !== "") await rm(root, { recursive: true, force: true });
});

const due = async (
  commit: string,
  check: object,
  today: object,
): Promise<{ readonly code: number; readonly out: string; readonly why: string }> => {
  const child = Bun.spawn([process.execPath, resolve("scripts/macos-due.ts"), commit], {
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH ?? ""}`,
      // As in a list of checks, which does not tell the steps.
      CHECK: JSON.stringify({ ...check, steps: undefined }),
      JOB: JSON.stringify(check),
      TODAY: JSON.stringify(today),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, why] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code: await child.exited, out, why };
};

test("a commit whose jobs got no runner is tried again", async () => {
  expect(await due("0123456789", NO_RUNNER, NO_RUNNER)).toEqual({
    code: 0,
    out: "due=yes\n",
    why: "01234567: not tested yet\n",
  });
});

test("a commit that was tested is not tested again, also when its tests failed", async () => {
  for (const tested of [TESTED, job("failure", "failure")])
    expect(await due("0123456789", tested, NO_RUNNER)).toMatchObject({
      code: 0,
      out: "due=no\n",
      why: expect.stringContaining("this commit was tested before"),
    });
});

test("a newer commit waits for tomorrow when main was tested today", async () => {
  expect(await due("0123456789", NO_RUNNER, TESTED)).toMatchObject({
    code: 0,
    out: "due=no\n",
    why: expect.stringContaining("main was tested today already"),
  });
});

test("without an answer of GitHub it says nothing, and fails", async () => {
  expect(await due("abcdef", TESTED, TESTED)).toMatchObject({ code: 2, out: "" });
});

// Under another name no commit would ever count as tested, and each night would test six times.
test("the macOS workflow has the job and the step that the script looks for", () => {
  const { jobs } = Bun.YAML.parse(readFileSync(resolve(".github/workflows/macos.yml"), "utf8")) as {
    jobs: Record<string, { needs?: string; if?: string; steps: { name?: string; run?: string }[] }>;
  };
  // A pull request and a run by hand skip `due`, and still test.
  expect(jobs[JOB]?.needs).toBe("due");
  expect(jobs.due?.if).toBe("github.event_name == 'schedule'");
  expect(jobs[JOB]?.if).toStartWith("${{ !cancelled() && (github.event_name != 'schedule' || ");
  const tests = jobs[JOB]?.steps.filter(({ run }) => run?.startsWith("bun run test ")) ?? [];
  expect(tests[0]?.name).toBe(STEP);
});
