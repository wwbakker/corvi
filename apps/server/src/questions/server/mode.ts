/** Where a change's agent asks its questions: what its workflow says, as the file stands now.
 *
 * Read from the workflow file directly, so the pane launch (which reads it to set a pane up)
 * and the Questions page (which says why a change receives no questions) agree. A workflow that
 * does not parse has no setting to read, and reads as the harness's own way. */
import { Effect, Result } from "effect";

import type { WorkflowQuestions } from "@corvi/contracts/change-workflow";
import type { QuestionsMode } from "@corvi/contracts/questions";
import type { Change } from "@corvi/changes/record";
import { parseChangeWorkflow, questionsOf, WORKFLOW_FILE } from "@corvi/change-workflow/model";

import { readChange, readSidecar } from "../../change/server/index.ts";

export const questionsModeOf = (change: Change): Effect.Effect<QuestionsMode> =>
  Effect.map(readSidecar(change.id, WORKFLOW_FILE), (text): QuestionsMode => {
    if (text.trim() === "") return "no-workflow";
    const parsed = parseChangeWorkflow(text);
    return Result.isFailure(parsed) ? "harness" : questionsOf(parsed.success);
  });

/** The environment variable that tells a pane's Corvi tools where its questions go. Set only for
 * `corvi`: a pane without it asks the way its harness does. */
export const QUESTIONS_ENV = "CORVI_QUESTIONS";

/** The host-metadata key a pane records the setting it was opened under, so a later change of the
 * setting can name the panes it does not reach. */
export const QUESTIONS_METADATA = "questions";

/** Where a pane of this change sends its questions, decided once, when the pane opens: its tools,
 * the notice and (for Claude) its flags are fixed from then on. A change that is gone reads as the
 * harness's own way. */
export const paneQuestionsOf = (changeId: string): Effect.Effect<WorkflowQuestions> =>
  Effect.gen(function* () {
    const change = yield* readChange(changeId).pipe(Effect.orElseSucceed(() => null));
    if (change === null) return "harness";
    return (yield* questionsModeOf(change)) === "corvi" ? "corvi" : "harness";
  });
