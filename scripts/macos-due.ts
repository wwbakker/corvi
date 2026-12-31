/**
 * Says whether the scheduled macOS workflow has something to test: `due=yes` or `due=no`, as a step of GitHub Actions
 * gives an output. Why is on stderr.
 *
 *   bun scripts/macos-due.ts [<commit>]     # the commit that is checked out, without one
 *
 * There is nothing to test when this commit was tested before, by a schedule or by hand, or when a schedule tested main
 * already today. A job that got no runner tested nothing, so the next hour tries again.
 *
 * Exit code: 0 with an answer, 2 when GitHub gave none. Needs `gh`, logged in to the repository's host.
 */
import { pages, run, type Standing } from "./github.ts";

/** The job of `.github/workflows/macos.yml` that tests, and its first step that does. */
export const JOB = "test-macos";
export const STEP = "Test";

type Job = Standing & { readonly id: number; readonly name: string };

const ENDED: readonly (string | null)[] = ["success", "failure"];

/** Whether a job came to an answer of the tests. One that got no runner, was cancelled or failed before the first test
 * did not. */
export const hasTested = ({ name, conclusion, steps }: Pick<Job, "name" | "conclusion" | "steps">): boolean =>
  name === JOB &&
  ENDED.includes(conclusion) &&
  (steps ?? []).some((step) => step.name === STEP && ENDED.includes(step.conclusion));

/** The jobs that ran for a commit, by any event and in every attempt. A check of GitHub Actions has the id of its job. */
const jobsOfCommit = (sha: string): readonly Job[] =>
  pages<{ check_runs: Job[] }>(`commits/${sha}/check-runs?check_name=${JOB}&filter=all&per_page=100`)
    .flatMap((page) => page.check_runs)
    // Without this each hour that had nothing to test would be a request.
    .filter(({ conclusion }) => ENDED.includes(conclusion))
    .map(({ id }) => JSON.parse(run("gh", ["api", `repos/{owner}/{repo}/actions/jobs/${id}`])) as Job);

/** The jobs of the scheduled runs of a day. */
const jobsOfDay = (day: string): readonly Job[] =>
  pages<{ workflow_runs: { id: number }[] }>(
    `actions/workflows/macos.yml/runs?event=schedule&created=${day}&per_page=100`,
  )
    .flatMap((page) => page.workflow_runs)
    .flatMap(({ id }) => pages<{ jobs: Job[] }>(`actions/runs/${id}/jobs?filter=all&per_page=100`))
    .flatMap((page) => page.jobs);

const main = (sha: string): void => {
  const day = new Date().toISOString().slice(0, 10);
  const why = jobsOfCommit(sha).some(hasTested)
    ? "this commit was tested before"
    : jobsOfDay(day).some(hasTested)
      ? "main was tested today already"
      : undefined;
  console.error(`${sha.slice(0, 8)}: ${why ?? "not tested yet"}`);
  console.log(`due=${why === undefined ? "yes" : "no"}`);
};

if (import.meta.main) {
  try {
    main(process.argv[2] ?? run("git", ["rev-parse", "HEAD"]).trim());
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
