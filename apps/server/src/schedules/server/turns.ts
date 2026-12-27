/** While the app runs: the end of a standing agent's turn ends the run it was given, and leaves it free for
 * the next. */
import { Effect, FiberSet, type Scope } from "effect";

import { announce } from "../../capabilities/bus.ts";
import { standingTurnEnded } from "../../projects/server/standing-agent.ts";
import { onWaiting } from "../../terminals/server/index.ts";
import { endStandingRuns } from "./state.ts";

/** Scoped: the subscription and what it started end with the scope. */
export const watchStandingTurns: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime<never, void, never>();
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      onWaiting(({ owner, sessionId, turnEnded }) => {
        if (owner?.role !== "project" || !turnEnded) return;
        standingTurnEnded(sessionId);
        const { workspace, project } = owner;
        run(
          endStandingRuns({ workspace, project }, sessionId).pipe(
            Effect.map((ended) => (ended ? announce("projects") : undefined)),
            Effect.catch((error) =>
              Effect.sync(() => console.error("could not end a schedule's run:", error.message)),
            ),
          ),
        );
      }),
    ),
    (stop) => Effect.sync(stop),
  );
});
