/** Where a change's agent asks its questions: what its workflow says, as the file stands now. For the
 * Questions page, which says why a change receives no questions; a pane reads the same settings when
 * it opens. */
import { Effect } from "effect";

import type { QuestionsMode } from "@corvi/contracts/questions";
import type { Change } from "@corvi/changes/record";

import { workflowPaneSettings } from "../../change-workflow/server/paneSettings.ts";

export const questionsModeOf = (change: Change): Effect.Effect<QuestionsMode> =>
  Effect.map(workflowPaneSettings(change), (settings) => settings?.questions ?? "no-workflow");

/** The host-metadata key a pane records the setting it was opened under, so a later change of the
 * setting can name the panes it does not reach. */
export const QUESTIONS_METADATA = "questions";
