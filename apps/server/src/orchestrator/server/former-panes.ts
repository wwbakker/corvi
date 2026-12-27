/** An orchestrator had a pane of its own before it became an agent among its project's terminals, and
 * before that there was one for a whole workspace. One still running when Corvi is updated has no page, so
 * its window is ended. The changes it started are windows of their own, and go on.
 *
 * Done at every start rather than as a migration: those convert files, and this is a program that runs in
 * the terminal host. */
import { Effect } from "effect";

import { messageOf } from "../../capabilities/effect/support.ts";
import { isFormerOrchestratorKey } from "../../terminals/server/owner.ts";
import { stopTerminalsWhere } from "../../terminals/server/windows.ts";

export const endFormerPanes: Effect.Effect<void> = Effect.tryPromise({
  try: () => stopTerminalsWhere(isFormerOrchestratorKey),
  catch: messageOf,
}).pipe(
  Effect.tap((ended) =>
    Effect.sync(() => {
      if (ended > 0)
        console.log(
          `ended ${ended} orchestrator pane(s): start it again from the project's Orchestrator view`,
        );
    }),
  ),
  Effect.catch((message) =>
    Effect.sync(() => console.error(`could not end the orchestrators' former panes: ${message}`)),
  ),
  Effect.asVoid,
);
