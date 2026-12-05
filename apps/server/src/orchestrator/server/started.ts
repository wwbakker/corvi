/**
 * When the orchestrator started each change's agent, for the start grace (`./model.ts`).
 *
 * In memory only, and on purpose: the grace covers the minute before an agent's reporter first
 * speaks, so after a server restart every agent old enough to matter has spoken already.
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
