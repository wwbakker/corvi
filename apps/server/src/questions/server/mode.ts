/** Where a change's agent asks its questions: what its workflow says, as the file stands now.
 *
 * For the Questions page, which says why a change receives no questions. A pane reads the same file
 * when it opens (`../../change-workflow/server/paneSettings.ts`). A workflow that does not parse has
 * no setting to read, and reads as the harness's own way there too. */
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

/** The host-metadata key a pane records the setting it was opened under, so a later change of the
 * setting can name the panes it does not reach. */
export const QUESTIONS_METADATA = "questions";
