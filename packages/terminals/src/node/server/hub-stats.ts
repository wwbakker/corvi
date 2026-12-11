/**
 * The hubs' observability: attachment counts, trace counters and each warm screen's cost, plus
 * the seams the terminal tests drive a hub through.
 */
import { counters, hubs } from "./hub.ts";
import { estimateScreenBytes } from "./screen-persistence.ts";

/** One warm screen's cheap footprint and persistence cost, without serializing it. */
export type HubScreenStats = {
  readonly key: string;
  readonly id: string;
  readonly incarnation: number;
  readonly cols: number;
  readonly rows: number;
  readonly bufferRows: number;
  readonly scrollbackRows: number;
  readonly estimatedBytes: number;
  readonly attached: boolean;
  readonly subscribers: number;
  /** Bytes of the last serve or persistence serialization, if either ran. */
  readonly serializedBytes: number;
  /** Persistence serializations and the last one's serialize time. */
  readonly persists: number;
  readonly lastPersistMs: number;
  readonly reprinting: boolean;
};

/** Attachment counts and trace counters, for the tests that pin one-attach, no-listener-leak,
 * when a serve or gap reprint ran, and how much the warm screens cost. */
export type HubStats = {
  hubs: number;
  attached: number;
  subscribers: number;
  serves: number;
  reprints: number;
  attaches: number;
  persists: number;
  lastServeMs: number;
  lastReprintMs: number;
  lastAttachMs: number;
  lastPersistMs: number;
  screens: HubScreenStats[];
};

export const hubStats = (): HubStats => {
  let attached = 0;
  let subscribers = 0;
  const screens: HubScreenStats[] = [];
  for (const hub of hubs.values()) {
    const isAttached = hub.attachment?.onData !== undefined;
    if (isAttached) attached++;
    subscribers += hub.subscribers.size;
    screens.push({
      key: hub.key,
      id: hub.id,
      incarnation: hub.incarnation,
      cols: hub.screen.cols,
      rows: hub.screen.rows,
      bufferRows: hub.screen.bufferRows,
      scrollbackRows: hub.screen.scrollbackRows,
      estimatedBytes: estimateScreenBytes(hub),
      attached: isAttached,
      subscribers: hub.subscribers.size,
      serializedBytes: hub.serializedBytes,
      persists: hub.persists,
      lastPersistMs: hub.lastPersistMs,
      reprinting: hub.reprintInFlight,
    });
  }
  return {
    hubs: hubs.size,
    attached,
    subscribers,
    serves: counters.serves,
    reprints: counters.reprints,
    attaches: counters.attaches,
    persists: counters.persists,
    lastServeMs: counters.lastServeMs,
    lastReprintMs: counters.lastReprintMs,
    lastAttachMs: counters.lastAttachMs,
    lastPersistMs: counters.lastPersistMs,
    screens,
  };
};

/** The grid a live hub's screen is at, for the tests that pin the gap reprint's size handling. */
export const hubGrid = (
  sessionId: string,
  incarnation: number,
): { readonly cols: number; readonly rows: number } | undefined => {
  const hub = hubs.get(`${sessionId}#${incarnation}`);
  return hub === undefined ? undefined : { cols: hub.screen.cols, rows: hub.screen.rows };
};

/** Test seam: the live hub's serialized screen, for a test that must wait for output to be
 * applied before it asks for a snapshot. */
export const screenForTest = (sessionId: string, incarnation: number): string | undefined => {
  const hub = hubs.get(`${sessionId}#${incarnation}`);
  return hub === undefined ? undefined : hub.screen.serialize().data;
};

/** Test seam: report host bytes without feeding the screen, so a test can open a serve's window at
 * a cutoff the screen has not reached. */
export const setReceivedForTest = (sessionId: string, incarnation: number, seq: number): void => {
  const hub = hubs.get(`${sessionId}#${incarnation}`);
  if (hub !== undefined) hub.received = Math.max(hub.received, seq);
};

/** Test seam: push a chunk into a serve's hold (the post-cutoff window). Returns false when no serve
 * is holding, so a test can poll for the window. */
export const holdChunkForTest = (
  sessionId: string,
  incarnation: number,
  seq: number,
  data: string,
): boolean => {
  const hub = hubs.get(`${sessionId}#${incarnation}`);
  if (hub === undefined || hub.hold === undefined || hub.disposed === true) return false;
  hub.hold.push({ seq, data: Buffer.from(data) });
  hub.received = Math.max(hub.received, seq + data.length);
  return true;
};

/** Test seam: let the screen reach a serve's cutoff (the bytes the host produced before the hold
 * began), so the serve proceeds and the hold window closes. */
export const applyCutoffForTest = (
  sessionId: string,
  incarnation: number,
  seq: number,
  data: string,
): void => {
  const hub = hubs.get(`${sessionId}#${incarnation}`);
  if (hub === undefined) return;
  hub.screen.write(Buffer.from(data), seq);
  hub.received = Math.max(hub.received, seq + data.length);
};
