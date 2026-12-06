/** Where a change's agent asks its questions: what its workflow says, as the file stands now.
 *
 * Read from the workflow file directly, so the harness launch (which reads it to set a pane up)
 * and the Questions page (which says why a change receives no questions) agree. A workflow that
 * does not parse has no setting to read, and reads as the harness's own way. */
import { Effect, Result } from "effect";

import type { QuestionsMode } from "@corvi/contracts/questions";
import type { Change } from "@corvi/changes/record";
import { parseChangeWorkflow, questionsOf, WORKFLOW_FILE } from "@corvi/change-workflow/model";

import { readSidecar } from "../../change/server/index.ts";

export const questionsModeOf = (change: Change): Effect.Effect<QuestionsMode> =>
  Effect.map(readSidecar(change.id, WORKFLOW_FILE), (text): QuestionsMode => {
    if (text.trim() === "") return "no-workflow";
    const parsed = parseChangeWorkflow(text);
    return Result.isFailure(parsed) ? "harness" : questionsOf(parsed.success);
  });
