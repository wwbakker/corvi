/**
 * What a restart makes the server forget, and for how long that matters. Agent statuses live in
 * server memory (`./status.ts`), so right after a start every agent window reads as idle until its
 * reporter speaks again (`silent` on a presented window).
 */

/** How long after this server started an agent window it has not heard from may be mid-turn. A
 * working reporter heartbeats every 20 seconds and a `working` older than a minute is dropped as
 * stale, so a minute after the start every working agent has spoken, and one still silent is not
 * working. */
export const RESTART_GRACE_MS = 60_000;

/** When this server process started. */
export const serverStartedAt = performance.timeOrigin;

/** Whether a server started at `startedAt` may still be missing a working agent's report. */
export const inRestartGrace = (now: number, startedAt: number = serverStartedAt): boolean =>
  now - startedAt < RESTART_GRACE_MS;
