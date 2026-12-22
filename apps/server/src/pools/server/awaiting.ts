/** The sessions whose agent is parked in `corvi subagent await` now. Such an agent is on a turn and
 * does nothing: it holds no active slot, or a pool with one could never start the subagent its agent
 * waits for. In memory only: an await ends with the server that parked it. */
import { Effect } from "effect";

const parked = new Map<string, number>();

export const isAwaitingSubagents = (sessionId: string): boolean => parked.has(sessionId);

/** `wait`, with the session counted as awaiting for as long as it runs, however it ends. */
export const whileAwaiting = <A, E, R>(
  sessionId: string | undefined,
  wait: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  sessionId === undefined
    ? wait
    : Effect.acquireUseRelease(
        Effect.sync(() => parked.set(sessionId, (parked.get(sessionId) ?? 0) + 1)),
        () => wait,
        () =>
          Effect.sync(() => {
            const left = (parked.get(sessionId) ?? 1) - 1;
            if (left <= 0) parked.delete(sessionId);
            else parked.set(sessionId, left);
          }),
      );
