/**
 * When the orchestrator started each change's agent, for the start grace, whether its agents were
 * seen working since, which ends the grace, and when they were last seen working, for the
 * cooldown (`./model.ts`).
 *
 * In memory only, and on purpose: the grace covers the minute before an agent is first seen
 * working, so a restart can only cut short the grace of a change started less than a minute
 * before it, whose agent then reads as waiting until it reports working (it frees its slot for
 * those seconds); a cooldown a restart cuts short frees one slot a little early, no more.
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

/** The changes the last read saw working: the next read that finds one stopped starts its
 * cooldown. Unlike `seenWorking`, a change leaves it at that read. */
const workingAtLastRead = new Set<string>();

/** The longest a parked wait goes without a read: its safety re-read (`./await.ts`). A stop found
 * later than this after the last sighting happened while nobody was reading, at a moment nobody
 * knows; it is taken as this long after the sighting, so a change that stopped long ago is not
 * given a fresh cooldown. */
const READ_GAP_MS = 15_000;

/** Note what one read saw of `changeId`: working now, or not. Answers when its agents were last
 * seen working, while that is within `cooldownMs` of `now`; an older sighting is forgotten.
 *
 * The first read that finds a working change stopped counts as its last sighting: the agent
 * stopped since the read before, and the reads are as fine as the news. The orchestrator's wait
 * re-reads the moment an agent's status flips, so this is when it stopped; a stop seen only by a
 * slower re-read keeps its slot a little longer, never shorter. A stop found after a longer gap
 * with no reads counts from at most `READ_GAP_MS` after the sighting. */
export const noteWorking = (
  changeId: string,
  working: boolean,
  cooldownMs: number,
  now: number = Date.now(),
): number | undefined => {
  if (working) {
    seenWorking.add(changeId);
    workingAtLastRead.add(changeId);
    lastWorkingAt.set(changeId, now);
    return now;
  }
  if (workingAtLastRead.delete(changeId)) {
    const sighting = lastWorkingAt.get(changeId);
    lastWorkingAt.set(changeId, sighting === undefined ? now : Math.min(now, sighting + READ_GAP_MS));
  }
  const at = lastWorkingAt.get(changeId);
  if (at === undefined) return undefined;
  if (now - at < cooldownMs) return at;
  lastWorkingAt.delete(changeId);
  return undefined;
};

/** Forget what is remembered of `changeId`: it was completed, cancelled or removed, and neither
 * its grace nor its cooldown can matter again. Keeps every record bounded by the open changes. */
export const forgetChange = (changeId: string): void => {
  startedAt.delete(changeId);
  lastWorkingAt.delete(changeId);
  seenWorking.delete(changeId);
  workingAtLastRead.delete(changeId);
};
