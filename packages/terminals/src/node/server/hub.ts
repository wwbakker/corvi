/**
 * The terminal hub's state: one hub per `(sessionId, incarnation)`, its subscribers and the
 * observability counters. The lifecycle (create, attach, serve, finish) is `./session.ts`'s;
 * persistence is `./screen-persistence.ts`'s and the stats `./hub-stats.ts`'s.
 */
import type { SessionEnd } from "../../model.ts";
import type { WorkerId } from "@corvi/contracts/runners";
import type { HostClient } from "@corvi/workers/node/host-client";
import type { Screen } from "./screen.ts";

export type Subscriber = {
  /** One output chunk, as the bytes the host delivered. */
  readonly send: (chunk: Uint8Array) => void;
  /** The serialized screen and the host offset it covers, sent before any live byte. */
  readonly snapshot: (frame: { readonly data: string; readonly offset: number }) => void;
  /** Why this subscriber is being let go: `"exit"` is the session ending (final), `"detached"`
   * is another window taking the one live client (the pane can take it back). */
  readonly onStop: (reason: "exit" | "detached") => void;
  /** Set when the page leaves before its attach finished, so a freshly attached screen is not
   * pinned by a socket that is already gone. */
  cancelled: boolean;
};

export type DataListener = (data: Buffer, incarnation: number, seq: number) => void;
export type ExitListener = (exitCode: number, signal: number, incarnation: number) => void;

/** A hub's listeners on one host connection. */
export type Attachment = {
  readonly client: HostClient;
  /** Kept from open until the session exits or the hub moves to another connection. */
  readonly onExit: ExitListener;
  /** Kept while the screen is fed, so it stays fed with no page; the one this hub pauses for. */
  onData?: DataListener;
};

/** A host chunk held while a page attach serializes. */
export type Held = { readonly seq: number; readonly data: Buffer };

export type Hub = {
  /** `sessionId#incarnation`: a reused session id gets a fresh hub and screen. */
  readonly key: string;
  /** The worker that holds the session. */
  readonly worker: WorkerId;
  readonly id: string;
  incarnation: number;
  /** Whether the window asked for the screen to stay after its session ends; see `KeptOpen` in
   * `session.ts`. */
  readonly keptOpen: (end: SessionEnd | undefined) => boolean;
  readonly screen: Screen;
  /** The grid the page wants. `repaintHub` grows back to the latest desired grid, so a resize
   * that lands during the jiggle is not clobbered by the captured size. */
  desiredCols: number;
  desiredRows: number;
  readonly subscribers: Set<Subscriber>;
  /** The host offset of the last byte received (fed to the screen, or held for an attach). */
  received: number;
  exited: boolean;
  /** How the session ended, once the host said so. */
  end?: SessionEnd;
  /** The hub's tie to the host: one connection and the listeners on it, moved whole when an attach
   * is retried on a new connection. */
  attachment?: Attachment;
  attaching?: Promise<void>;
  /** While a page is attaching: the bytes after its cutoff, held until the snapshot is sent and
   * the subscriber registered. Set synchronously with `attachingPage`, which is the claim. */
  hold?: Held[];
  /** An attach has claimed the hub (its guard and claim are one synchronous step); the session's
   * exit waits for it to finish. */
  attachingPage?: boolean;
  /** The newest page waiting for an in-flight snapshot to finish. A newcomer (the page's
   * unnamed→named rename, a second tab) is queued here rather than answered with a final `exit`. */
  queued?: Subscriber;
  /** The screen changed since it was last written to the store. */
  dirty: boolean;
  /** Host bytes received but not yet fed to the screen, coalesced into one write/send per turn. */
  pending: Held[];
  /** The bytes in `pending`, for the batch bound. */
  pendingBytes: number;
  /** Host bytes received and not yet parsed by the screen: in `pending`, in `hold`, or queued in the
   * parser. Over a bound, the hub pauses the host connection (`session.ts`). */
  unapplied: number;
  /** A flush is queued for this turn. */
  flushScheduled: boolean;
  /** The host ring had a gap at attach, so the first view after it must reprint the screen. */
  needsReprint: boolean;
  /** The gap reprint is running after the page's snapshot; its bytes stream to the page. */
  reprintInFlight: boolean;
  /** When the screen was last written to the store, for the cadence. */
  lastPersist: number;
  /** Bytes of the last serialized screen, whether that serialization served a page or persisted. */
  serializedBytes: number;
  /** Serializations for persistence, and how long the last one took. */
  persists: number;
  lastPersistMs: number;
  /** The screen has been disposed; a stale `TerminalSession` must not attach to it. */
  disposed?: boolean;
  /** The host ring's join from the attach reply: where its oldest retained byte is and whether the
   * replay was truncated. The ring tail can begin mid-escape, so this records the join for
   * diagnostics and a future "history before X"; it is not needed for the resume itself. */
  ring?: { readonly oldestSeq: number; readonly truncated: boolean };
};

/** The live hubs, keyed by `sessionId#incarnation`. Owned by `./session.ts`, which creates and
 * drops them (and runs the persistence sweep while any exist); the other modules read them. */
export const hubs = new Map<string, Hub>();

/** Test/observability counters, reset by `closeAttachments`. */
export type HubCounters = {
  serves: number;
  reprints: number;
  attaches: number;
  persists: number;
  lastServeMs: number;
  lastReprintMs: number;
  lastAttachMs: number;
  lastPersistMs: number;
};

export const counters: HubCounters = {
  serves: 0,
  reprints: 0,
  attaches: 0,
  persists: 0,
  lastServeMs: 0,
  lastReprintMs: 0,
  lastAttachMs: 0,
  lastPersistMs: 0,
};

/** Zero the counters, for `closeAttachments`. */
export const resetCounters = (): void => {
  counters.serves = 0;
  counters.reprints = 0;
  counters.attaches = 0;
  counters.persists = 0;
  counters.lastServeMs = 0;
  counters.lastReprintMs = 0;
  counters.lastAttachMs = 0;
  counters.lastPersistMs = 0;
};
