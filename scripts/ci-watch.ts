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
 * A job that never got a runner tested nothing. It is no failure and no pass: the others are waited for, and
 * then it is named with the command that starts it again.
 *
 * Exit code: 0 everything passed, 1 something failed, 2 not known (a job or all of the CI never started, the
 * time is up, or `gh` does not work). Needs `gh`, logged in to the repository's host.
 */
import { stripVTControlCharacters } from "node:util";
import { failedOutright, parseTestLog } from "./ci-flakes.ts";
import { GREEN, neverStarted, pages, run, type Standing } from "./github.ts";

const POLL_MS = 15_000;
const LOG_WAIT_MS = 30_000;
/** How long a commit may have no CI at all. GitHub needs some seconds after a push. */
const START_MS = 120_000;
/** How many looks in a row may go wrong, so that a short network failure does not end the wait. */
const MAX_ERRORS = 5;

/** A workflow job, a workflow run that has no job to speak for it, or a check of another GitHub app. */
export interface Check extends Standing {
  readonly name: string;
  readonly url: string;
  /** The job's id, which its log is asked by. Only a job has one, and tells its steps. */
  readonly jobId?: number;
}

export interface Failure {
  readonly check: Check;
  readonly reason: string;
}

export interface Verdict {
  readonly state: "none" | "running" | "passed" | "failed" | "not-started";
  readonly failures: readonly Failure[];
  readonly notStarted: readonly Check[];
  readonly running: readonly Check[];
}

const isGreen = (check: Check): boolean => check.status === "completed" && GREEN.has(check.conclusion ?? "");

const failureOf = (check: Check): Failure | undefined => {
  // Before the steps: one that may fail (`continue-on-error`) leaves its job green.
  if (isGreen(check) || neverStarted(check)) return undefined;
  const step = check.steps?.find(({ conclusion }) => conclusion === "failure" || conclusion === "timed_out");
  if (step !== undefined) return { check, reason: `step failed: ${step.name}` };
  if (check.status !== "completed") return undefined;
  return { check, reason: check.conclusion ?? "no conclusion" };
};

/** What GitHub's API says of a job, a workflow run and a check alike. */
interface RawCheck {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly html_url: string;
}

export type RawJob = RawCheck & Pick<Check, "steps">;

export interface RawRun extends RawCheck {
  readonly workflow_id: number;
  readonly event: string;
}

const checkOf = ({ name, status, conclusion, html_url }: RawCheck): Check => ({
  name,
  status,
  conclusion,
  url: html_url,
});

/** Of several runs of one workflow for one event, the newest: it replaces the ones before it. */
export const newestRuns = (runs: readonly RawRun[]): readonly RawRun[] => {
  const newest = new Map<string, RawRun>();
  for (const workflow of runs) {
    const key = `${workflow.workflow_id} ${workflow.event}`;
    if (workflow.id > (newest.get(key)?.id ?? 0)) newest.set(key, workflow);
  }
  return [...newest.values()];
};

/** A workflow run's jobs. The run itself is there too when they do not tell how it stands: it has none
 * yet, or it failed without one (a workflow file that GitHub cannot read). */
export const checksOfRun = (workflow: RawRun, jobs: readonly RawJob[]): readonly Check[] => {
  const checks = jobs.map((job) => ({ ...checkOf(job), jobId: job.id, steps: job.steps }));
  const itself = checkOf(workflow);
  const untold =
    failureOf(itself) !== undefined &&
    !checks.some((check) => failureOf(check) !== undefined || neverStarted(check));
  return checks.length === 0 || untold ? [...checks, itself] : checks;
};

/** What the checks say together. One failure decides it, whatever still runs. `workflowsDone` is
 * whether every workflow run is over: a job that waits for another is not in the list yet. */
export const verdictOf = (checks: readonly Check[], workflowsDone: boolean): Verdict => {
  const failures = checks.map(failureOf).filter((failure) => failure !== undefined);
  const failed = new Set(failures.map(({ check }) => check));
  const running = checks.filter((check) => check.status !== "completed" && !failed.has(check));
  const notStarted = checks.filter(neverStarted);
  const told = { failures, notStarted, running };
  if (failures.length > 0) return { state: "failed", ...told };
  if (checks.length === 0) return { state: "none", ...told };
  if (!workflowsDone || running.length > 0) return { state: "running", ...told };
  return { state: notStarted.length > 0 ? "not-started" : "passed", ...told };
};

/** What a failed job's log says went wrong: the tests that failed, or else its error lines. */
export const reasonsIn = (log: string): readonly string[] => {
  const text = stripVTControlCharacters(log).replaceAll("\r", "");
  const tests = failedOutright(parseTestLog(text)).map(({ file, name }) => `${file}: ${name}`);
  if (tests.length > 0) return [...new Set(tests)];
  return text
    .split("\n")
    .filter((line) => line.includes("##[error]"))
    .map((line) => line.slice(line.indexOf("##[error]") + "##[error]".length));
};

const look = (sha: string): Verdict => {
  const runs = newestRuns(
    pages<{ workflow_runs: RawRun[] }>(`actions/runs?head_sha=${sha}&per_page=100`).flatMap(
      (page) => page.workflow_runs,
    ),
  );
  const ofRuns = runs.flatMap((workflow) =>
    checksOfRun(
      workflow,
      pages<{ jobs: RawJob[] }>(`actions/runs/${workflow.id}/jobs?per_page=100`).flatMap((page) => page.jobs),
    ),
  );
  const others = pages<{ check_runs: (RawCheck & { app: { slug: string } | null })[] }>(
    `commits/${sha}/check-runs?per_page=100`,
  )
    .flatMap((page) => page.check_runs)
    // A job is told by its run. A check that a workflow made itself, as linters do, is not.
    .filter(({ app, html_url }) => app?.slug !== "github-actions" || !html_url.includes("/job/"));
  return verdictOf(
    [...ofRuns, ...others.map(checkOf)],
    runs.length > 0 && runs.every(({ status }) => status === "completed"),
  );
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

/** What to say of the jobs that never got a runner. */
const sayNotStarted = (checks: readonly Check[]): void => {
  for (const { name, url, jobId } of checks) {
    console.log(`NOT STARTED  ${name} (it never got a runner, so it tested nothing)\n  ${url}`);
    if (jobId !== undefined) console.log(`  again: gh run rerun --job ${jobId}`);
  }
};

const report = async ({ failures, notStarted, running }: Verdict): Promise<void> => {
  for (const { check, reason } of failures) console.log(`FAILED  ${check.name} (${reason})\n  ${check.url}`);
  sayNotStarted(notStarted);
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
    if (verdict?.state === "not-started") {
      sayNotStarted(verdict.notStarted);
      return 2;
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
