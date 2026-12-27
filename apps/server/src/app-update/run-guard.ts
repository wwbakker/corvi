/**
 * One build of the app at a time: an update, an install from a worktree, or an install on a phone. They
 * write the same checkout, so a second one is refused, never raced.
 */
import { Effect, Schema, Semaphore } from "effect";

/** When this process started: what finished before it is what this process runs. */
export const SERVER_STARTED_AT = Date.now();

/** Another run is already going; a second one would race it for the tree and the journal. */
export class UpdateBusy extends Schema.TaggedError<UpdateBusy>()("UpdateBusy", {
  reason: Schema.String,
}) {}

/** The holder is a token, so a late release from a run that already let go can never free the next
 * run's guard. */
export type RunToken = symbol;

let running: RunToken | undefined;
const guardLock = Semaphore.makeUnsafe(1);

/** The guard for a new run, taken before anything reads or writes, and held until the background run
 * ends. */
export const takeGuard = (): Effect.Effect<RunToken, UpdateBusy> =>
  guardLock.withPermit(
    Effect.suspend(() => {
      if (running !== undefined)
        return Effect.fail(new UpdateBusy({ reason: "an update or an install is already running" }));
      const token = Symbol("app-update run");
      running = token;
      return Effect.succeed(token);
    }),
  );

/** Let go of the guard, if this token still holds it. */
export const releaseGuard = (token: RunToken): Effect.Effect<void> =>
  Effect.sync(() => {
    if (running === token) running = undefined;
  });

/** A run's last write and the release of its guard as one step, so no start is refused for a run whose
 * record already reads finished. */
export const closeGuarded = <A, E, R>(
  token: RunToken,
  lastWrite: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => guardLock.withPermit(lastWrite.pipe(Effect.ensuring(releaseGuard(token))));
