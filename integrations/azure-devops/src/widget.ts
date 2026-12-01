/**
 * The Azure DevOps card's pipeline rows: presentation of the provider facts in `./pipelines.ts`
 * (`pipelineFacts`), so workflows and the CLI can read the facts without a widget.
 */
import { Effect } from "effect";
import type { WidgetItemDto as WidgetItem, WidgetStateDto as WidgetState } from "@corvi/contracts/api";
import type { Cache, Settings, Shell, Workspace } from "@corvi/contracts/capabilities";
import { pipelineFacts, type PipelineFacts, type PipelineRunFacts, type Run } from "./pipelines.ts";

/** A queued or running build is pending; anything but success is a problem worth a red dot. */
// Pure and synchronous: nothing for an Effect to wrap.
export function runState(run: Run): WidgetState {
  if (run.status !== "completed") return "pending";
  switch (run.result) {
    case "succeeded":
      return "ok";
    case "partiallySucceeded":
    case "canceled":
      return "warn";
    default:
      return "error";
  }
}

const runRow = ({ run, url, expectedMs, version }: PipelineRunFacts): WidgetItem => {
  const done = run.status === "completed";
  return {
    label: run.buildNumber,
    detail: [done ? (run.result ?? "completed") : run.status, version].filter(Boolean).join(" · "),
    url,
    state: runState(run),
    // A finished build is as old as its finish time. A running one says nothing here: its
    // progress bar is already counting the same seconds, from the same moment.
    at: done ? (run.finishTime ?? run.startTime ?? undefined) : undefined,
    progress: !done && run.startTime ? { startedAt: run.startTime, expectedMs } : undefined,
  };
};

/** One row per pipeline, with its runs as children. An empty answer is no row at all rather than
 * a row saying so: a repository built by GitHub Actions, or by pipelines in another project, has
 * nothing here to show. */
export const pipelineRows = (facts: PipelineFacts, pr?: number): { items: WidgetItem[]; count: number } => {
  if (facts.kind === "unavailable") {
    return { items: [{ label: "pipelines", detail: facts.message, state: "error" }], count: 0 };
  }
  const items = facts.pipelines.map(({ definition, runs }): WidgetItem => {
    const children = runs.map(runRow);
    return {
      label: definition.name,
      // Runs speak for themselves when listed; their absence does not.
      detail: children.length
        ? undefined
        : `no runs for ${pr ? "this pull request or branch" : "this branch"}`,
      // The newest run is the truth about a pipeline: an older failure that a later run fixed
      // must not keep the dot red. The failed run keeps its own red dot in the list.
      state: children[0]?.state ?? "none",
      children,
    };
  });
  return { items, count: facts.pipelines.reduce((n, p) => n + p.runs.length, 0) };
};

/** The pipeline rows for this change in `repo`. */
export const pipelineItems = (
  change: { branch: string; workspace?: string },
  repo: string,
  pr?: number,
): Effect.Effect<{ items: WidgetItem[]; count: number }, never, Shell | Workspace | Cache | Settings> =>
  Effect.map(pipelineFacts(change, repo, pr), (facts) => pipelineRows(facts, pr));
