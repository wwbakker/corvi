/** What the scripts about the CI share: asking GitHub, and what a job that got no runner looks like. */
import { spawnSync } from "node:child_process";

export const run = (command: string, args: readonly string[]): string => {
  const result = spawnSync(command, [...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed: ${result.stderr.trim() || "no output"}`);
  }
  return result.stdout;
};

/** Every page of a list that GitHub's API answers. */
export const pages = <T>(path: string): readonly T[] =>
  JSON.parse(run("gh", ["api", "--paginate", "--slurp", `repos/{owner}/{repo}/${path}`])) as T[];

export const GREEN: ReadonlySet<string> = new Set(["success", "skipped", "neutral"]);

/** How a job stands, as GitHub's API and `gh` both say it. */
export interface Standing {
  readonly status: string;
  readonly conclusion: string | null;
  readonly steps?: readonly { readonly name: string; readonly conclusion: string | null }[];
}

/** Whether a job is over without a step of it: GitHub cancels one that got no runner in 15 minutes, and calls its
 * workflow failed. What tells no steps is not known to be such a job. */
export const neverStarted = ({ status, conclusion, steps }: Standing): boolean =>
  status === "completed" && !GREEN.has(conclusion ?? "") && steps?.length === 0;
