/**
 * When the orchestrator started each change's agent, for the start grace, and when each change's
 * agents were last seen working, for the cooldown (`./model.ts`).
 *
 * In memory only, and on purpose: the grace covers the minute before an agent's reporter first
 * speaks, so after a server restart every agent old enough to matter has spoken already; a
 * cooldown a restart cuts short frees one slot a little early, no more.
 */

const startedAt = new Map<string, number>();

export const rememberStart = (changeId: string, at: number = Date.now()): void => {
  startedAt.set(changeId, at);
};

/** When `changeId`'s agent was started, while that is within `graceMs` of `now`. An older start
 * says nothing any more and is forgotten, so the record does not grow with every change. */
export const startedAtOf = (
  changeId: string,
  graceMs: number,
  now: number = Date.now(),
): number | undefined => {
  const at = startedAt.get(changeId);
  if (at === undefined) return undefined;
  if (now - at < graceMs) return at;
  startedAt.delete(changeId);
  return undefined;
};

const lastWorkingAt = new Map<string, number>();

/** Note what one read saw of `changeId`: working now, or not. Answers when its agents were last
 * seen working, while that is within `cooldownMs` of `now`; an older sighting is forgotten.
 * "Last seen" is as fine as the reads: the orchestrator's wait re-reads every two seconds. */
export const noteWorking = (
  changeId: string,
  working: boolean,
  cooldownMs: number,
  now: number = Date.now(),
): number | undefined => {
  if (working) {
    lastWorkingAt.set(changeId, now);
    return now;
  }
  const at = lastWorkingAt.get(changeId);
  if (at === undefined) return undefined;
  if (now - at < cooldownMs) return at;
  lastWorkingAt.delete(changeId);
  return undefined;
};

/** Forget what is remembered of `changeId`: it was completed, cancelled or removed, and neither
 * its grace nor its cooldown can matter again. Keeps both records bounded by the open changes. */
export const forgetChange = (changeId: string): void => {
  startedAt.delete(changeId);
  lastWorkingAt.delete(changeId);
};
