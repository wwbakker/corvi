/**
 * Runs the tests on whichever of the user's machines has room: `bun run test:offload`.
 *
 * It is one job of `offload` (https://github.com/wwbakker/offload), in the container that `offload.Dockerfile`
 * describes. The job has the files as they were when it started, so they may be edited meanwhile. This checkout needs no
 * `node_modules`. What it is given goes to `scripts/test-run.ts`.
 *
 * All that the job printed is in `.offload/test.log`; here come the lines without the tests that passed. The last one is
 * the result: `passed`, `FAILED`, or `no result` when the job ended before the tests did, as when its machine was lost. It
 * exits 127 where there is no `offload`.
 */
import { mkdirSync, writeFileSync } from "node:fs";

const LOG = ".offload/test.log";
/** Tests ask git questions, and a job does not have the repository: in a worktree, `.git` only names a folder. One of them builds
 * what was committed last. */
export const WITH_GIT = [
  "git init --quiet",
  "git add --all",
  "git -c user.name=offload -c user.email=offload@corvi.test commit --quiet --message=files",
  "exec",
].join(" && ");

/** How the tests ended, by the exit code of the job and what it printed. The runner always ends with its own result. */
export const outcomeOf = (code: number, output: string): "passed" | "FAILED" | "no result" => {
  if (code === 0) return "passed";
  return /^scripts\/test-run\.ts: FAILED/m.test(output) ? "FAILED" : "no result";
};

const main = async (): Promise<number> => {
  if (Bun.which("offload") === null) {
    console.error("scripts/test-offload.ts: there is no `offload` here: use `bun run test`");
    return 127;
  }
  // As in CI: other jobs can run beside it.
  const run = `${WITH_GIT} bun scripts/test-run.ts "$@"`;
  const job = Bun.spawn(
    [
      "offload",
      "run",
      "--env=CORVI_TEST_WAIT_SCALE=3",
      "--",
      "sh",
      "-c",
      run,
      "sh",
      ...process.argv.slice(2),
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  // `offload` stops the job when it is interrupted, wherever that runs.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => job.kill("SIGINT"));
  const [stdout, stderr, code] = await Promise.all([
    new Response(job.stdout).text(),
    new Response(job.stderr).text(),
    job.exited,
  ]);
  const output = `${stdout}${stderr}`;
  mkdirSync(".offload", { recursive: true });
  writeFileSync(LOG, output);
  const outcome = outcomeOf(code, output);
  if (outcome !== "passed")
    console.log(
      output
        .split("\n")
        .filter((line) => !line.startsWith("(pass) "))
        .join("\n"),
    );
  console.log(`scripts/test-offload.ts: ${outcome}, all of it is in ${LOG}`);
  return outcome === "passed" ? 0 : 1;
};

if (import.meta.main) process.exit(await main());
