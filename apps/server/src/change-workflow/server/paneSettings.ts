/** What a change's workflow says about its agents' panes: where questions go and where work is
 * delegated. A pane reads it once, when it opens: its tools, its notices and its harness's flags and
 * configuration are fixed from then on. A workflow that does not parse says nothing. */
import { Effect, Result } from "effect";

import type { WorkflowQuestions, WorkflowSubagents } from "@corvi/contracts/change-workflow";
import type { Change } from "@corvi/changes/record";
import { parseChangeWorkflow, questionsOf, WORKFLOW_FILE } from "@corvi/change-workflow/model";

import { readChange, readSidecar } from "../../change/server/index.ts";

export type PaneSettings = {
  readonly questions: WorkflowQuestions;
  /** Absent: the agent has Corvi's subagents and its harness's own. */
  readonly subagents?: WorkflowSubagents;
};

/** A pane nothing was said about: everything the harness's own way. */
export const UNSET_PANE: PaneSettings = { questions: "harness" };

/** What the change's workflow says, as the file stands now; undefined when it has no workflow. */
export const workflowPaneSettings = (change: Change): Effect.Effect<PaneSettings | undefined> =>
  Effect.map(readSidecar(change.id, WORKFLOW_FILE), (text): PaneSettings | undefined => {
    if (text.trim() === "") return undefined;
    const parsed = parseChangeWorkflow(text);
    if (Result.isFailure(parsed)) return UNSET_PANE;
    const { subagents } = parsed.success;
    return { questions: questionsOf(parsed.success), ...(subagents === undefined ? {} : { subagents }) };
  });

/** The settings of a pane opened now in this change. */
export const paneSettingsOf = (change: Change): Effect.Effect<PaneSettings> =>
  Effect.map(workflowPaneSettings(change), (settings) => settings ?? UNSET_PANE);

/** The same, by the change's id. A change that is gone says nothing. */
export const paneSettingsOfId = (changeId: string): Effect.Effect<PaneSettings> =>
  Effect.gen(function* () {
    const change = yield* readChange(changeId).pipe(Effect.orElseSucceed(() => null));
    return change === null ? UNSET_PANE : yield* paneSettingsOf(change);
  });
