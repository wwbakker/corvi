/**
 * Screen persistence: writing dirty hub screens to the snapshot store (`./snapshots.ts`) on a
 * cadence, on a lost host connection, and synchronously on a controlled shutdown.
 */
import type { ScreenSnapshot } from "./screen.ts";
import { cadenceMs, logLine, traceEnabled, tracePeriodMs } from "./session-log.ts";
import { SNAPSHOT_MAX_BYTES, forgetSnapshot, setSnapshots, type SnapshotInput } from "./snapshots.ts";
import { counters, hubs, type Hub } from "./hub.ts";

/** The trace's last emission, so the 250 ms persistence tick can carry a 5 s trace. */
let lastTraceAt = 0;

/** Start the trace period over, for `closeAttachments`. */
export const resetSweepTrace = (): void => {
  lastTraceAt = 0;
};

export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** A cheap footprint estimate: 12 bytes a cell plus ~0.5 KB a row (the numbers the screen record
 * uses). It reads the buffer's row count, never serializes. */
export const estimateScreenBytes = (hub: Hub): number => {
  const rows = hub.screen.bufferRows;
  return rows * hub.screen.cols * 12 + rows * 512;
};

/** What a dirty screen yields for the store: an `input` to write, `"empty"` when the screen is
 * genuinely empty (so any stored entry is dropped), or undefined when there is nothing to do — a
 * clean screen, a serializer that threw, or a serialization too large for the store's cap, in
 * which case the previous entry is kept and the screen stays dirty. */
const screenSnapshot = (hub: Hub): SnapshotInput | "empty" | undefined => {
  if (!hub.dirty) return undefined;
  const startedAt = Date.now();
  let snapshot: ScreenSnapshot;
  try {
    snapshot = hub.screen.serialize();
  } catch {
    // Do not re-serialize on every 250 ms tick: a failed attempt still waits for the cadence.
    hub.lastPersist = Date.now();
    return undefined;
  }
  const bytes = byteLength(snapshot.data);
  hub.serializedBytes = bytes;
  hub.lastPersistMs = Date.now() - startedAt;
  if (snapshot.data === "") return "empty";
  if (bytes > SNAPSHOT_MAX_BYTES) {
    // The store cannot hold this screen; wait for the next cadence instead of hammering the
    // serializer every sweep tick.
    hub.lastPersist = Date.now();
    return undefined;
  }
  return { sessionId: hub.id, incarnation: hub.incarnation, data: snapshot.data, highWater: snapshot.offset };
};

/** Count a screen that actually reached the store (a write or an empty-screen forget). */
const countPersist = (hub: Hub): void => {
  hub.persists += 1;
  counters.persists += 1;
  counters.lastPersistMs = hub.lastPersistMs;
};

/** Mark screens stored: `dirty` clears only after the write succeeded; `lastPersist` always moves,
 * so a failed write retries on the next cadence rather than on every tick. */
const markStored = (entries: readonly { readonly hub: Hub }[], at: number, stored: boolean): void => {
  for (const { hub } of entries) {
    hub.lastPersist = at;
    if (stored) {
      hub.dirty = false;
      countPersist(hub);
    }
  }
};

/** Write one dirty screen (session exit or lost host connection). */
export const persistScreen = (hub: Hub): void => {
  const result = screenSnapshot(hub);
  if (result === undefined) return;
  if (result === "empty") {
    if (forgetSnapshot(hub.id, hub.incarnation)) {
      hub.dirty = false;
      countPersist(hub);
    }
    hub.lastPersist = Date.now();
    return;
  }
  markStored([{ hub }], Date.now(), setSnapshots([result]));
};

/** Write every dirty screen in one pass, for the controlled shutdown. Synchronous on purpose: a
 * signal handler has no time to await, and the store persists with a rename. */
export const flushScreens = (): void => {
  const due: { hub: Hub; input: SnapshotInput }[] = [];
  const empty: Hub[] = [];
  for (const hub of hubs.values()) {
    const result = screenSnapshot(hub);
    if (result === "empty") empty.push(hub);
    else if (result !== undefined) due.push({ hub, input: result });
  }
  if (due.length > 0) {
    markStored(due, Date.now(), setSnapshots(due.map((entry) => entry.input)));
  }
  for (const hub of empty) {
    if (forgetSnapshot(hub.id, hub.incarnation)) {
      hub.dirty = false;
      countPersist(hub);
    }
  }
};

/** The persistence tick: write dirty screens on the cadence. Cheap enough to run often, so the
 * cadence can be read per tick (and shortened by a test). One store write per tick however many
 * screens are due. A screen is never released here: it stays warm for the life of its session.
 * `onHostLost` is the lifecycle's answer to a hub whose host connection is gone. */
export const sweepScreens = (onHostLost: (hub: Hub) => void): void => {
  const now = Date.now();
  const cadence = cadenceMs();
  const traceDue = traceEnabled() && now - lastTraceAt >= tracePeriodMs();
  if (traceDue) lastTraceAt = now;
  const due: { hub: Hub; input: SnapshotInput }[] = [];
  const empty: Hub[] = [];
  for (const hub of hubs.values()) {
    if (hub.attachingPage) continue; // an in-flight attach owns the screen right now
    if (!hub.exited && hub.client?.isClosed() === true) {
      // The host connection is gone: nothing can feed this screen again, and `ensureAttached`
      // would see the old listener and never retry. Persist what it has, end any page (the pty's
      // owner is unreachable), and drop the hub unless a kept-open window still wants the frozen
      // screen. This is the small stopgap until host-death adoption is designed.
      onHostLost(hub);
      continue;
    }
    if (!hub.dirty || now - hub.lastPersist < cadence) continue;
    const result = screenSnapshot(hub);
    if (result === "empty") empty.push(hub);
    else if (result !== undefined) due.push({ hub, input: result });
  }
  if (due.length > 0) {
    markStored(due, now, setSnapshots(due.map((entry) => entry.input)));
  }
  for (const hub of empty) {
    if (forgetSnapshot(hub.id, hub.incarnation)) {
      hub.dirty = false;
      countPersist(hub);
    }
    hub.lastPersist = now;
  }
  if (traceDue) {
    for (const hub of hubs.values()) {
      logLine(
        `[terminals] screen ${hub.key} grid=${hub.screen.cols}x${hub.screen.rows} bufferRows=${hub.screen.bufferRows} scrollbackRows=${hub.screen.scrollbackRows} estBytes=${estimateScreenBytes(hub)} attached=${hub.dataListener !== undefined ? 1 : 0} subscribers=${hub.subscribers.size} serializedBytes=${hub.serializedBytes} persists=${hub.persists} lastPersistMs=${hub.lastPersistMs} reprinting=${hub.reprintInFlight ? 1 : 0}`,
      );
    }
  }
};
