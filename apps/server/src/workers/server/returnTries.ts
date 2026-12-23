/** When a change whose return from a worker failed is tried again: each try copies its checkouts
 * whole, so a return that keeps failing is tried less and less often. */

const FIRST_PAUSE_MS = 3_000;
const LONGEST_PAUSE_MS = 60_000;

/** How long after the `failures`th failure in a row the next try is. */
export const pauseAfter = (failures: number): number =>
  Math.min(FIRST_PAUSE_MS * 2 ** (failures - 1), LONGEST_PAUSE_MS);

export type ReturnTries = {
  /** Whether a change may be tried now. A worker that connected again is tried at once: what
   * stood in the way may have been the connection. */
  readonly due: (changeId: string, connection: unknown) => boolean;
  readonly failed: (changeId: string, connection: unknown) => void;
  /** The change came back, or something runs there again: the next failure is a first one. */
  readonly forget: (changeId: string) => void;
};

export const returnTries = (now: () => number = Date.now): ReturnTries => {
  const failures = new Map<string, { count: number; again: number; connection: unknown }>();
  return {
    due: (changeId, connection) => {
      const last = failures.get(changeId);
      return last === undefined || last.connection !== connection || now() >= last.again;
    },
    failed: (changeId, connection) => {
      const last = failures.get(changeId);
      const count = last !== undefined && last.connection === connection ? last.count + 1 : 1;
      failures.set(changeId, { count, again: now() + pauseAfter(count), connection });
    },
    forget: (changeId) => void failures.delete(changeId),
  };
};
