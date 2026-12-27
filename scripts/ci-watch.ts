/**
 * Waits for the CI of a commit, and ends as soon as something in it fails: the other jobs can take
 * many minutes more, and no answer of theirs makes the commit green.
 *
 *   bun run ci:watch                 # the commit that is checked out
 *   bun run ci:watch 286             # the head of a pull request
 *   bun run ci:watch --timeout=60    # give up after so many minutes (default 45)
 *
 * A job counts as failed from its first failed step, before it has cleaned up. GitHub gives a job's log
 * only once the job is over, so the names of the failed tests can take a few seconds longer: the failure
 * is printed at once, and the log is waited for LOG_WAIT_MS at most.
 *
 * Exit code: 0 everything passed, 1 something failed, 2 not known (no CI started, the time is up, or
 * `gh` does not work). Needs `gh`, logged in to the repository's host.
 */
import { spawnSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { failedOutright, parseTestLog } from "./ci-flakes.ts";

const POLL_MS = 15_000;
const LOG_WAIT_MS = 30_000;
/** How long a commit may have no CI at all. GitHub needs some seconds after a push. */
const START_MS = 120_000;
/** How many looks in a row may go wrong, so that a short network failure does not end the wait. */
const MAX_ERRORS = 5;

/** A workflow job, or a check that another GitHub app reports. */
export interface Check {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly url: string;
  /** The job's id, which its log is asked by. Not there for a check of another app. */
  readonly jobId?: number;
  readonly steps?: readonly {
    readonly name: string;
    readonly conclusion: string | null;
  }[];
}

export interface Failure {
  readonly check: Check;
  readonly reason: string;
}

export interface Verdict {
  readonly state: "none" | "running" | "passed" | "failed";
  readonly failures: readonly Failure[];
  readonly running: readonly Check[];
}

const GREEN = new Set(["success", "skipped", "neutral"]);

const failureOf = (check: Check): Failure | undefined => {
  const step = check.steps?.find(({ conclusion }) => conclusion === "failure" || conclusion === "timed_out");
  if (step !== undefined) return { check, reason: `step failed: ${step.name}` };
  if (check.status !== "completed" || GREEN.has(check.conclusion ?? "")) return undefined;
  return { check, reason: check.conclusion ?? "no conclusion" };
};

/** What the checks say together. One failure decides it, whatever still runs. `workflowsDone` is
 * whether every workflow run is over: a job that waits for another is not in the list yet. */
export const verdictOf = (checks: readonly Check[], workflowsDone: boolean): Verdict => {
  const failures = checks.map(failureOf).filter((failure) => failure !== undefined);
  const running = checks.filter(({ status }) => status !== "completed");
  if (failures.length > 0) return { state: "failed", failures, running };
  if (checks.length === 0) return { state: "none", failures, running };
  return { state: workflowsDone && running.length === 0 ? "passed" : "running", failures, running };
};

/** What a failed job's log says went wrong: the tests that failed, or else its error lines. */
export const reasonsIn = (log: string): readonly string[] => {
  const text = stripVTControlCharacters(log).replaceAll("\r", "");
  const tests = failedOutright(parseTestLog(text)).map(({ file, name }) => `${file}: ${name}`);
  if (tests.length > 0) return tests;
  return text
    .split("\n")
    .filter((line) => line.includes("##[error]"))
    .map((line) => line.slice(line.indexOf("##[error]") + "##[error]".length));
};

const run = (command: string, args: readonly string[]): string => {
  const result = spawnSync(command, [...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed: ${result.stderr.trim() || "no output"}`);
  }
  return result.stdout;
};

const api = <T>(path: string): T => JSON.parse(run("gh", ["api", `repos/{owner}/{repo}/${path}`])) as T;

interface RawCheck {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly html_url: string;
}

const look = (sha: string): Verdict => {
  const runs = api<{ workflow_runs: { id: number; status: string }[] }>(
    `actions/runs?head_sha=${sha}&per_page=100`,
  ).workflow_runs;
  const jobs = runs.flatMap(
    ({ id }) =>
      api<{ jobs: (RawCheck & Pick<Check, "steps">)[] }>(`actions/runs/${id}/jobs?per_page=100`).jobs,
  );
  const others = api<{ check_runs: (RawCheck & { app: { slug: string } })[] }>(
    `commits/${sha}/check-runs?per_page=100`,
  ).check_runs.filter(({ app }) => app.slug !== "github-actions");
  const checks = [
    ...jobs.map((job) => ({ ...job, url: job.html_url, jobId: job.id })),
    ...others.map(({ name, status, conclusion, html_url }) => ({ name, status, conclusion, url: html_url })),
  ];
  return verdictOf(checks, runs.length > 0 && runs.every(({ status }) => status === "completed"));
};

/** A job's log, or nothing while GitHub does not have it. */
const logOf = (jobId: number): string | undefined => {
  try {
    // It has colors in it, which `gh` prints only when asked to.
    return run("gh", ["api", "--allow-escape-sequences", `repos/{owner}/{repo}/actions/jobs/${jobId}/logs`]);
  } catch {
    return undefined;
  }
};

const report = async ({ failures, running }: Verdict): Promise<void> => {
  for (const { check, reason } of failures) console.log(`FAILED  ${check.name} (${reason})\n  ${check.url}`);
  if (running.length > 0) console.log(`not waited for: ${running.map(({ name }) => name).join(", ")}`);
  const end = Date.now() + LOG_WAIT_MS;
  for (const { check } of failures) {
    if (check.jobId === undefined) continue;
    let log = logOf(check.jobId);
    while (!log && Date.now() < end) {
      await Bun.sleep(3_000);
      log = logOf(check.jobId);
    }
    console.log(`\n${check.name}:`);
    if (log) for (const reason of reasonsIn(log)) console.log(`  ${reason}`);
    else console.log("  GitHub has no log of it yet: see the link above");
  }
};

const usage = "usage: bun run ci:watch [<pull request number>] [--timeout=<minutes>]";

const main = async (args: readonly string[]): Promise<number> => {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    return 0;
  }
  const timeout = args.find((arg) => arg.startsWith("--timeout="));
  const minutes = timeout === undefined ? 45 : Number(timeout.slice("--timeout=".length));
  const rest = args.filter((arg) => arg !== timeout);
  if (!(minutes > 0) || rest.length > 1 || rest.some((arg) => !/^\d+$/.test(arg))) {
    console.error(usage);
    return 2;
  }
  const [pullRequest] = rest;
  const sha =
    pullRequest === undefined
      ? run("git", ["rev-parse", "HEAD"]).trim()
      : run("gh", ["pr", "view", pullRequest, "--json", "headRefOid", "--jq", ".headRefOid"]).trim();
  console.log(`CI of ${sha.slice(0, 8)}`);

  const start = Date.now();
  let errors = 0;
  let shown = "";
  while (Date.now() - start < minutes * 60_000) {
    let verdict: Verdict | undefined;
    try {
      verdict = look(sha);
      errors = 0;
    } catch (error) {
      errors += 1;
      if (errors >= MAX_ERRORS) throw error;
    }
    if (verdict?.state === "failed") {
      await report(verdict);
      return 1;
    }
    if (verdict?.state === "passed") {
      console.log("passed");
      return 0;
    }
    if (verdict?.state === "none" && Date.now() - start > START_MS) {
      console.error("no CI started for this commit: is it pushed, and does its pull request merge?");
      return 2;
    }
    const waiting = verdict?.running.map(({ name }) => name).join(", ") ?? "";
    if (waiting !== "" && waiting !== shown) {
      console.log(`waiting for: ${waiting}`);
      shown = waiting;
    }
    await Bun.sleep(POLL_MS);
  }
  console.error(`not finished after ${minutes} minutes`);
  return 2;
};

if (import.meta.main) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
