/** The agent windows of a change that a change of its questions setting did not reach: where a
 * pane's questions go is fixed when it opens (`./mode.ts`), so the Questions page names the
 * windows to restart. Best-effort: a host that cannot be asked names none. */
import { Effect } from "effect";

import type { QuestionsMode, QuestionsWindowDto } from "@corvi/contracts/questions";
import type { Change } from "@corvi/changes/record";

import { changeOwner, listWindows, livePanes } from "../../terminals/server/index.ts";
import { staleWindowIds } from "../model.ts";
import { QUESTIONS_METADATA } from "./mode.ts";

export const staleWindows = (
  change: Change,
  mode: QuestionsMode,
): Effect.Effect<readonly QuestionsWindowDto[]> =>
  Effect.gen(function* () {
    const owner = changeOwner(change.id);
    const panes = yield* Effect.tryPromise(() => livePanes(owner));
    const stale = staleWindowIds(
      mode,
      panes.map((pane) => ({
        window: pane.window,
        subagent: pane.metadata.subagentId !== undefined,
        questions: pane.metadata[QUESTIONS_METADATA],
      })),
    );
    // The windows' labels cost a registry read: only for a change that has a window to name.
    if (stale.size === 0) return [];
    return (yield* listWindows(owner))
      .filter((window) => window.agent && stale.has(window.id))
      .map((window) => ({ id: window.id, label: window.label }));
  }).pipe(Effect.orElseSucceed((): readonly QuestionsWindowDto[] => []));
