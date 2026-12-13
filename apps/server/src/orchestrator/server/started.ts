/**
 * When the orchestrator started each change's agent, for the start grace, whether its agents were
 * seen working since, which ends the grace, and when they were last seen working, for the
 * cooldown (`./model.ts`).
 *
 * In memory only, and on purpose: the grace covers the minute before an agent is first seen
 * working, and a cooldown a restart cuts short frees one slot a little early, no more. What a
 * restart would otherwise cost — every agent reading as idle until it reports again, the start
 * grace of a just-started change gone — the restart grace in `./model.ts` covers: an agent window
 * not heard from since the server started counts as working for a minute.
 *
 * Kept for the workspace's other changes too, for their cooldown.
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

/** The changes whose agents were seen working since this server started them (or since it
 * started, for one it did not): what ends the start grace (`./model.ts`). */
const seenWorking = new Set<string>();

/** Whether `changeId`'s agents were seen working since its start, as `noteWorking` recorded. */
export const wasSeenWorking = (changeId: string): boolean => seenWorking.has(changeId);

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
    seenWorking.add(changeId);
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
 * its grace nor its cooldown can matter again. */
export const forgetChange = (changeId: string): void => {
  startedAt.delete(changeId);
  lastWorkingAt.delete(changeId);
  seenWorking.delete(changeId);
};

/** Forget the sightings of every change not in `existing`, the changes there are: one deleted
 * without being seen finished leaves nothing behind, and an id used again starts afresh. With
 * `forgetChange` for the finished ones, this keeps the sightings bounded by the open changes.
 * Start times are left alone: each expires a minute after its start, and the change a start made
 * may be newer than the listing `existing` came from. */
export const forgetSightingsExcept = (existing: ReadonlySet<string>): void => {
  for (const changeId of [...lastWorkingAt.keys()])
    if (!existing.has(changeId)) lastWorkingAt.delete(changeId);
  for (const changeId of [...seenWorking]) if (!existing.has(changeId)) seenWorking.delete(changeId);
};
