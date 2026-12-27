/**
 * The whole test suite in parts, each a job of `offload`, which runs it in a container on whichever of
 * the user's machines has room (https://github.com/wwbakker/offload).
 *
 *   bun run test:offload
 *
 * The parts are the groups of `scripts/test-run.ts`: the unit files, which use a whole machine by
 * themselves, and the browser files, which run one at a time and so gain most from being split. A job
 * has the files as they were when it started: sources may be saved while it runs. It runs in what
 * `offload.Dockerfile` says.
 *
 * What a part printed is in `.offload/test/<part>.log`, and what a failed browser test saw in
 * `.offload/<job>/test-artifacts/`: the log names the job. The last line is the result
 * (`scripts/test-offload.ts: passed`, or `FAILED: <parts>`), and so is the exit code: 0 or 1, or 127
 * where there is no `offload`. A part whose machine was lost says nothing about the tests: it is named
 * apart, as `no result: <parts>`.
 *
 * It imports only Bun and `node:` modules: this checkout needs no `node_modules`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Where `offload` puts results. Git ignores it. */
const RESULTS = ".offload/test";

/** `git ls-files` answers questions here, and a job does not have the user's repository: in a worktree
 * `.git` only names a folder of another place. */
const WITH_GIT = "git init --quiet && git add --all && exec";

export interface TestPart {
  readonly name: string;
  /** The arguments for `scripts/test-run.ts`. */
  readonly args: readonly string[];
}

export const shardsOf = (mode: string, count: number): readonly TestPart[] =>
  Array.from({ length: count }, (_, index) => ({
    name: `${mode}-${index + 1}`,
    args: [mode, `--shard=${index + 1}/${count}`],
  }));

/** The terminal files are two parts because one of them takes most of their time. */
export const TEST_PARTS: readonly TestPart[] = [
  { name: "unit", args: ["unit"] },
  ...shardsOf("e2e-terminal", 2),
  ...shardsOf("e2e-rest", 4),
];

export const offloadCommand = (part: TestPart): readonly string[] => [
  "offload",
  "run",
  // As in CI: other parts can run beside it.
  "--env=CORVI_TEST_WAIT_SCALE=3",
  "--env=CORVI_TEST_ARTIFACTS=test-artifacts",
  "--out=test-artifacts",
  "--",
  "sh",
  "-c",
  `${WITH_GIT} bun scripts/test-run.ts ${part.args.join(" ")}`,
];

/** The output without the tests that passed. */
export const withoutPassed = (output: string): string =>
  output
    .split("\n")
    .filter((line) => !line.startsWith("(pass) "))
    .join("\n");

/** How a part ended. */
export type Outcome = "passed" | "failed" | "no result";

/** The test runner always ends with its own result: without one, the job ended before the tests did. */
export const outcomeOf = (code: number, output: string): Outcome => {
  if (code === 0) return "passed";
  return /^scripts\/test-run\.ts: FAILED/m.test(output) ? "failed" : "no result";
};

/** The last line: every part passed, or which failed and which have no result. */
export const resultOf = (
  outcomes: readonly { readonly name: string; readonly outcome: Outcome }[],
): string => {
  const named = (outcome: Outcome): string =>
    outcomes
      .filter((part) => part.outcome === outcome)
      .map((part) => part.name)
      .join(", ");
  const parts = [
    ...(named("failed") === "" ? [] : [`FAILED: ${named("failed")}`]),
    ...(named("no result") === "" ? [] : [`no result: ${named("no result")}`]),
  ];
  return parts.length === 0 ? "passed" : parts.join("; ");
};

const lastLine = (output: string): string => output.trimEnd().split("\n").at(-1) ?? "";

const seconds = (since: number): string => `${Math.round((performance.now() - since) / 1000)} s`;

const runPart = async (part: TestPart, stopping: AbortSignal): Promise<Outcome> => {
  const start = performance.now();
  const job = Bun.spawn([...offloadCommand(part)], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  // `offload` stops the job when it is interrupted, wherever that runs.
  stopping.addEventListener("abort", () => job.kill("SIGINT"));
  if (stopping.aborted) job.kill("SIGINT");
  const [stdout, stderr, code] = await Promise.all([
    new Response(job.stdout).text(),
    new Response(job.stderr).text(),
    job.exited,
  ]);
  const log = join(RESULTS, `${part.name}.log`);
  writeFileSync(log, `${stdout}${stderr}`);
  const outcome = outcomeOf(code, `${stdout}\n${stderr}`);
  if (outcome === "failed") console.log(withoutPassed(`${stdout}${stderr}`));
  const said = {
    passed: "passed",
    failed: `FAILED (exit ${code})`,
    "no result": `no result (exit ${code}: ${lastLine(stderr) || lastLine(stdout)})`,
  }[outcome];
  console.log(`${part.name}: ${said} in ${seconds(start)}, ${log}`);
  return outcome;
};

const main = async (): Promise<number> => {
  if (Bun.which("offload") === null) {
    console.error("scripts/test-offload.ts: there is no `offload` here: use `bun run test`");
    return 127;
  }
  mkdirSync(RESULTS, { recursive: true });
  const stopping = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stopping.abort());
  const start = performance.now();
  const outcomes = await Promise.all(
    TEST_PARTS.map(async (part) => ({ name: part.name, outcome: await runPart(part, stopping.signal) })),
  );
  console.log(`scripts/test-offload.ts: ${resultOf(outcomes)} (${seconds(start)})`);
  return outcomes.every(({ outcome }) => outcome === "passed") ? 0 : 1;
};

if (import.meta.main) process.exit(await main());
