/** There was one orchestrator for a whole workspace before each project had its own. One still running when
 * Corvi is updated has no page and picks up nothing, so its window is ended. The changes it started are
 * windows of their own, and go on.
 *
 * Done at every start rather than as a migration: those convert files, and this is a program that runs in
 * the terminal host. */
import { Effect } from "effect";

import { messageOf } from "../../capabilities/effect/support.ts";
import { isWorkspaceOrchestratorKey } from "../../terminals/server/owner.ts";
import { stopTerminalsWhere } from "../../terminals/server/windows.ts";

export const endWorkspaceOrchestrators: Effect.Effect<void> = Effect.tryPromise({
  try: () => stopTerminalsWhere(isWorkspaceOrchestratorKey),
  catch: messageOf,
}).pipe(
  Effect.tap((ended) =>
    Effect.sync(() => {
      if (ended > 0) console.log("ended the orchestrator of a whole workspace: each project has its own now");
    }),
  ),
  Effect.catch((message) =>
    Effect.sync(() => console.error(`could not end the orchestrator of a whole workspace: ${message}`)),
  ),
  Effect.asVoid,
);
