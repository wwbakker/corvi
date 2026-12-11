/**
 * The WebSocket's terminal half: the server-owned screen and the hub that feeds it.
 *
 * One hub exists per `(sessionId, incarnation)`. It owns the single host attachment for that
 * session — always, while the screen exists, not only while a page is attached — feeds every host
 * byte into a headless xterm (`./screen.ts`), and serves pages from it. A page that connects gets
 * a `snapshot` of the serialized screen with the host byte offset it covers, then the live bytes
 * after that offset. The page sends only input and `resize`; the offset is the server's.
 *
 * The race an attach has to close: bytes that arrive between serializing the screen and
 * registering the subscriber. `subscribe` holds those bytes — they are not fed to the screen —
 * until the snapshot has been sent and the subscriber registered, then replays them in order, so
 * the page sees the screen as of the snapshot and every byte after it, once.
 *
 * `kill()` means detach, never kill: closing a page leaves the shell and the screen running, and
 * the host listener stays because the screen exists. The exit of the session ends the hub.
 *
 * Persistence: a screen is written to `./snapshots.ts` while it is dirty on a cadence, and
 * synchronously on a controlled shutdown. The screen is warm for the life of its session: the hub
 * attaches the host when the screen is created and keeps the attachment until the session exits,
 * whether or not a page is looking. On creation a screen is seeded from the store and the host
 * attaches from the stored offset; see `hubFor` for the gap policy and its visible cost. A host
 * ring gap (`reply.truncated`) is the only reason a view reprints the screen, and the reprint is
 * issued after the first view's snapshot so its bytes stream to the page. "Exact" here is
 * screen-content exact: the serializer restores the text and the modes it knows, not every parser
 * state, and the stored offset can fall mid-escape.
 *
 * Flow control: the parser is slower than a program that only prints. A hub whose screen is behind
 * pauses the host connection until it has caught up (`feedScreen`), and the host then pauses the
 * printing pty, so a flood waits in the program that makes it rather than in memory here.
 *
 * The socket protocol is `./terminal-socket.ts`'s; persistence is `./screen-persistence.ts`'s.
 */
import type { SessionEnd } from "../../model.ts";
import { SessionNotFoundError, type HostClient } from "../host-client.ts";
import { hostClient } from "./host-connection.ts";
import { makeScreen, type ScreenText } from "./screen.ts";
import {
  MAX_BATCH_BYTES,
  PAUSE_UNAPPLIED_BYTES,
  RESUME_UNAPPLIED_BYTES,
  SWEEP_TICK_MS,
  logFailure,
  terminalUnavailable,
  trace,
} from "./session-log.ts";
import { snapshotOf, type Grid } from "./snapshots.ts";
import { clearEndedScreens, endedScreenText, keepEndedScreen } from "./ended-screens.ts";
import {
  counters,
  hubs,
  resetCounters,
  type DataListener,
  type ExitListener,
  type Hub,
  type Subscriber,
} from "./hub.ts";
import { byteLength, persistScreen, resetSweepTrace, sweepScreens } from "./screen-persistence.ts";
import type { TerminalSession } from "./terminal-socket.ts";

export { terminalUnavailable };

/** Whether a session's window wants its screen kept after the session ends (a kept-open command
 * window whose frozen output stays for a later look), asked when it exits with how it ended
 * (undefined when the host was lost and nobody knows). The window registry
 * decides; the application passes the question in, bound to the session, when it creates a
 * screen, so this module knows sessions, not windows or who owns them. */
export type KeptOpen = (end: SessionEnd | undefined) => boolean;
export { flushScreens } from "./screen-persistence.ts";
export type { ScreenText };

/** The persistence sweep's timer. It runs exactly while hubs exist — started by the first hub,
 * stopped when the last one goes — so importing this module starts nothing, and it never keeps
 * a process alive on its own. */
let sweepTimer: ReturnType<typeof setInterval> | undefined;

/** A hub whose host is gone: its connection closed, or the host it reaches now does not have its
 * session. Nothing can feed its screen again. Persist what it has, end any page (the pty's owner
 * is unreachable), and drop the hub unless a kept-open window still wants the frozen screen. An
 * attach serializing the screen finishes first, and ends the hub itself. This is the small
 * stopgap until host-death adoption is designed. */
const onHostLost = (hub: Hub): void => {
  hub.exited = true;
  detachHost(hub);
  persistScreen(hub);
  if (!hub.attachingPage) finish(hub);
};

const addHub = (hub: Hub): void => {
  hubs.set(hub.key, hub);
  if (sweepTimer === undefined) {
    sweepTimer = setInterval(() => sweepScreens(onHostLost), SWEEP_TICK_MS);
    sweepTimer.unref();
  }
};

const removeHub = (key: string): void => {
  hubs.delete(key);
  if (hubs.size === 0 && sweepTimer !== undefined) {
    clearInterval(sweepTimer);
    sweepTimer = undefined;
  }
};

/** Invalidates reprints still running when the attachments are reset. */
let reprintEpoch = 0;

/** Get-or-create synchronously: two concurrent opens of one incarnation cannot each make a hub. */
const hubFor = (
  id: string,
  incarnation: number,
  size: { readonly cols: number; readonly rows: number },
  keptOpen: KeptOpen,
): Hub => {
  const key = `${id}#${incarnation}`;
  const existing = hubs.get(key);
  if (existing !== undefined) return existing;
  const hub: Hub = {
    key,
    id,
    incarnation,
    keptOpen,
    screen: makeScreen(size),
    desiredCols: size.cols,
    desiredRows: size.rows,
    subscribers: new Set(),
    received: 0,
    exited: false,
    dirty: false,
    pending: [],
    pendingBytes: 0,
    unapplied: 0,
    flushScheduled: false,
    needsReprint: false,
    reprintInFlight: false,
    lastPersist: 0,
    serializedBytes: 0,
    persists: 0,
    lastPersistMs: 0,
  };
  // Seed the screen from the store when one exists for this exact incarnation. The host then
  // attaches from `received` (the stored offset), so one server's resume is exact — with the
  // caveats in the module and `screen.ts` docs: "exact" is the screen content the serializer can
  // restore (text and the modes it knows, not every parser state, and the stored offset can fall
  // mid-escape). Gap policy: when the host's ring has already evicted past the stored offset,
  // there is a hole between it and the ring's oldest byte. We keep the deep screen and let the
  // ring's incremental bytes land on top of it rather than rebuild — the store exists for deep
  // history, and rebuilding would forfeit it. The visible cost is that those incremental bytes
  // address a screen state from an older offset, so a TUI that never fully redraws can look
  // scrambled until its next paint; the hole is bounded by the host replay ring, not by the missing
  // span. `screen.write`'s monotonic offset keeps the ring's older seqs from pulling the stored
  // high-water back. A gap sets `needsReprint`, so the first view after it reprints the screen.
  const stored = snapshotOf(id, incarnation);
  if (stored !== undefined && stored.data !== "") {
    // Seed across geometry can reflow: a screen stored at one grid size, seeded into a window the
    // page now shows at another, is reflowed by the headless terminal. The P3 record should say so.
    hub.screen.seed(stored.data, stored.highWater);
    hub.received = stored.highWater;
    hub.lastPersist = Date.now();
  }
  addHub(hub);
  return hub;
};

/** Let a hub go. What an ended session last showed stays readable as text; a hub that only lost its
 * host did not see an end, and its session may live on. */
const dropHub = (hub: Hub): void => {
  hub.disposed = true;
  removeHub(hub.key);
  if (hub.end === undefined) hub.screen.dispose();
  else keepEndedScreen(hub.key, hub.screen, hub.received);
};

/** Tell the hub's live client the session is gone and forget the hub — unless the window asked to
 * be kept open, whose frozen screen stays for a later look. */
const finish = (hub: Hub): void => {
  const subscribers = [...hub.subscribers];
  hub.subscribers.clear();
  release(hub);
  if (!hub.keptOpen(hub.end)) {
    dropHub(hub);
  }
  for (const subscriber of subscribers) subscriber.onStop("exit");
};

/** The exit of a session ends the hub whenever it happens, page or no page. An attach that is
 * serializing the last screen is allowed to finish first, so it serves what the session left. */
const onSessionExit =
  (hub: Hub): ExitListener =>
  (exitCode, signal) => {
    if (hub.exited) return;
    // The last output can arrive in the same turn as the exit: feed it now, or it is lost to the
    // page and to the screen's last text.
    flushHub(hub);
    hub.exited = true;
    hub.end = { exitCode, signal };
    // A dead session emits nothing: stop listening now. An attach serializing the last screen is
    // allowed to finish first, so it serves what the session left.
    detachHost(hub);
    const kept = hub.keptOpen(hub.end);
    // The session's last screen is worth keeping before the hub lets go: a kept-open window's frozen
    // output survives a restart through it, and an ordinary screen simply gets its last state.
    persistScreen(hub);
    if (hub.attachingPage) return;
    if (hub.subscribers.size > 0) {
      finish(hub);
      return;
    }
    // No page: the screen may still be wanted, but only a kept-open window froze its output on
    // purpose. P2 owns the full eviction policy; this is the cheap stopgap for the rest.
    if (!kept) {
      dropHub(hub);
    }
  };

/** Tie the hub to `client`, listening for the session's exit there. A hub tied to another
 * connection (an attach retried after the old one was lost) moves whole: listening on the old one
 * would leave the sweep asking about a dead connection and the session's exit unheard. */
const watchExit = (hub: Hub, client: HostClient): void => {
  if (hub.attachment?.client === client) return;
  detachHost(hub);
  const onExit = onSessionExit(hub);
  hub.attachment = { client, onExit };
  client.onExit(hub.id, onExit);
};

/** Remove the host data listener, and stop holding the connection for it. Called on a failed
 * attach; never on a page's detach, because the screen exists whether or not a page is attached. */
const release = (hub: Hub): void => {
  const attachment = hub.attachment;
  if (attachment?.onData === undefined) return;
  attachment.client.offData(hub.id, attachment.onData);
  attachment.onData = undefined;
  // Nothing more arrives for this hub, so it must not keep the other sessions waiting.
  attachment.client.resumeReading(hub.key);
};

/** Untie the hub from its connection: on exit, host loss, a move to another connection, and the
 * tests' reset. */
const detachHost = (hub: Hub): void => {
  const attachment = hub.attachment;
  if (attachment === undefined) return;
  release(hub);
  attachment.client.offExit(hub.id, attachment.onExit);
  hub.attachment = undefined;
};

/** Feed received host bytes to the screen, and read on from the host once the parser caught up. */
const feedScreen = (hub: Hub, bytes: Uint8Array, seq: number): void => {
  hub.screen.write(bytes, seq, () => {
    hub.unapplied -= bytes.length;
    // The current connection, not the one these bytes came on: `unapplied` counts across both,
    // and a retried attach's connection may be waiting on bytes the old one delivered.
    if (hub.unapplied <= RESUME_UNAPPLIED_BYTES) hub.attachment?.client.resumeReading(hub.key);
  });
};

/** Feed one turn's host bytes to the screen and the page in a single write and a single send:
 * fewer parser passes and frames than one per host chunk. Bounded: the listener flushes at once
 * when the batch reaches `MAX_BATCH_BYTES`, so a flood cannot grow it without limit. */
const flushHub = (hub: Hub): void => {
  hub.flushScheduled = false;
  if (hub.pending.length === 0 || hub.disposed === true) return;
  const chunks = hub.pending;
  hub.pending = [];
  hub.pendingBytes = 0;
  const first = chunks[0]!;
  const bytes = chunks.length === 1 ? first.data : Buffer.concat(chunks.map((chunk) => chunk.data));
  if (hub.hold !== undefined) {
    hub.hold.push({ seq: first.seq, data: bytes });
    return;
  }
  feedScreen(hub, bytes, first.seq);
  for (const subscriber of hub.subscribers) subscriber.send(bytes);
};

/** Whether this hub can no longer be resized or fed: its screen is disposed or its session ended. */
const stopped = (hub: Hub): boolean => hub.disposed === true || hub.exited;

/** Force a full-screen program to reprint its whole view by jiggling its pty size. The reprint is
 * issued after the snapshot, so its bytes stream to the registered page and are fed to the screen
 * at the same time. The page may briefly see the one-column-narrower shrink view; the final grow is
 * returned to the latest desired grid, which is also the grid the page converges to. Hiding only
 * the shrink output would need a byte boundary we cannot know without waiting for quiet, which
 * this path deliberately does not do.
 *
 * The headless screen is resized in step so it stays at the pty's grid. A resize that lands during
 * the jiggle wins: the grow reads `desiredCols`/`desiredRows` after the shrink round trip, and the
 * screen is matched to the latest desired grid afterwards (the page's own resize has already sent
 * the pty resize in order). */
const repaintHub = async (hub: Hub): Promise<boolean> => {
  if (stopped(hub)) return false;
  const client = await hostClient();
  if (stopped(hub)) return false;
  // The hold drain writes the replay tail without awaiting it. Wait for the bytes already
  // delivered to the screen to parse before changing its grid; this is not a wait for quiet.
  await hub.screen.whenApplied(hub.received);
  if (stopped(hub)) return false;
  const shrinkCols = Math.max(1, hub.desiredCols - 1);
  const shrinkRows = hub.desiredRows;
  const shrinkApplied = await client.resize(hub.id, shrinkCols, shrinkRows).catch(() => false);
  if (stopped(hub)) return false;
  hub.screen.resize(shrinkCols, shrinkRows);
  // Read the desired grid **after** the shrink: a resize may have landed while the pty was small.
  const growCols = hub.desiredCols;
  const growRows = hub.desiredRows;
  const growApplied = await client.resize(hub.id, growCols, growRows).catch(() => false);
  if (stopped(hub)) return false;
  // The page's resize, if one landed during the grow await, is already ordered to the pty; match
  // the screen to the latest desired grid rather than the captured one.
  hub.screen.resize(hub.desiredCols, hub.desiredRows);
  return shrinkApplied === true && growApplied === true;
};

/** Issue a gap reprint after the snapshot and the hold are done, without awaiting it: the jiggle's
 * bytes stream to the page and are fed to the screen, so a busy program does not delay the view.
 * The counter and timing are recorded on completion, and a failure puts the gap back for the next
 * view to retry. */
const issueReprint = (hub: Hub): void => {
  if (hub.reprintInFlight || hub.disposed === true || hub.exited) return;
  hub.needsReprint = false;
  hub.reprintInFlight = true;
  const epoch = reprintEpoch;
  const startedAt = Date.now();
  void repaintHub(hub)
    .then((jiggled) => {
      if (!jiggled || epoch !== reprintEpoch || hub.disposed === true || hub.exited) return;
      counters.reprints += 1;
      counters.lastReprintMs = Date.now() - startedAt;
      trace(`reprinted ${hub.key}`, startedAt);
    })
    .catch((error: unknown) => {
      logFailure(`reprint ${hub.key} failed`, error);
      if (epoch === reprintEpoch && hub.disposed !== true && !hub.exited) hub.needsReprint = true;
    })
    .finally(() => {
      hub.reprintInFlight = false;
    });
};

/** Attach to the host once, from the offset already received, and feed every byte to the screen.
 * The screen starts empty and the host replays its ring, so this is the session's whole history
 * the ring still holds; the first chunk's `seq` anchors the screen's offset. A failed attach
 * releases the listener and rethrows, so the hub stays retryable. */
const ensureAttached = async (hub: Hub): Promise<void> => {
  if (hub.attachment?.onData !== undefined) return;
  if (hub.attaching !== undefined) return hub.attaching;
  const promise = (async (): Promise<void> => {
    const client = await hostClient();
    watchExit(hub, client);
    const attachment = hub.attachment!;
    const listener: DataListener = (data, _incarnation, seq) => {
      hub.received = Math.max(hub.received, seq + data.length);
      hub.dirty = true;
      hub.pending.push({ seq, data });
      hub.pendingBytes += data.length;
      hub.unapplied += data.length;
      if (hub.unapplied > PAUSE_UNAPPLIED_BYTES) client.pauseReading(hub.key);
      if (!hub.flushScheduled) {
        hub.flushScheduled = true;
        setImmediate(() => flushHub(hub));
      }
      // A turn already large enough is fed now rather than waiting: the batch stays bounded.
      if (hub.pendingBytes >= MAX_BATCH_BYTES) flushHub(hub);
    };
    attachment.onData = listener;
    client.onData(hub.id, listener);
    const startedAt = Date.now();
    try {
      const reply = await client.attach(hub.id, hub.received);
      // Record the ring's join. A truncated replay is the gap policy's case and the only reason a
      // view reprints; the oldest byte can fall mid-escape, so the join itself is diagnostic.
      hub.ring = { oldestSeq: reply.oldestSeq, truncated: reply.truncated };
      if (reply.truncated && !hub.exited) hub.needsReprint = true;
      counters.attaches += 1;
      counters.lastAttachMs = Date.now() - startedAt;
      trace(
        `attached ${hub.key} since=${hub.received} oldest=${reply.oldestSeq} truncated=${reply.truncated}`,
        startedAt,
      );
    } catch (error) {
      // Do not stay half-attached: a later connect retries this from the same offset.
      release(hub);
      // Unless the host does not have the session: no retry can attach it, so the hub ends.
      if (error instanceof SessionNotFoundError && hub.attachment?.client === client) onHostLost(hub);
      throw error;
    }
  })();
  hub.attaching = promise;
  try {
    await promise;
  } finally {
    if (hub.attaching === promise) hub.attaching = undefined;
  }
};

/** Start a serve, catching a post-`finally` throw so it never becomes an unhandled rejection. */
const startServe = (hub: Hub, subscriber: Subscriber): void => {
  void serve(hub, subscriber).catch((error: unknown) => {
    logFailure(`serving ${hub.key} threw after its finally`, error);
    try {
      subscriber.onStop("exit");
    } catch {
      // the page is already gone; the exit frame is best-effort
    }
  });
};

/** Serve one page: serialize the screen at the offset received so far, hold the bytes after it,
 * then hand the page the snapshot and every byte since. A warm screen is a serialize-and-send; only
 * a host-ring gap issues a reprint, after the snapshot, without delaying it. */
const serve = async (hub: Hub, subscriber: Subscriber): Promise<void> => {
  counters.serves += 1;
  const startedAt = Date.now();
  // Claim the hub synchronously: the guard and the claim are one step, so two attaches racing the
  // await below cannot both pass — the second would orphan the first's held bytes.
  hub.attachingPage = true;
  let queuedNext = false;
  try {
    // One live client per hub, newest wins. An established subscriber may be the previous socket
    // still closing — the page switched away and back before the server processed the close — so a
    // reattach supersedes it instead of being refused, which would strand the returning pane on an
    // `exit`. The superseded page is told it was detached — the terminal is another window's now,
    // so it stops streaming but may take it back — not that the session is gone. A genuine second
    // tab is not distinguishable from this at the hub, so it supersedes too.
    const superseded = [...hub.subscribers];
    hub.subscribers.clear();
    for (const old of superseded) old.onStop("detached");
    // The screen is attached from the moment it opens (`ensureScreen`), so this is a no-op for a
    // warm hub; it remains the retry point after a failed attach.
    await ensureAttached(hub);
    // Feed the current batch before holding anything: the cutoff below includes it, and a byte left
    // pending would go into `hold` (which is only applied after the snapshot) and deadlock
    // `whenApplied`. After this, only bytes that arrive later are held.
    flushHub(hub);
    const cutoff = hub.received;
    hub.hold = [];
    try {
      await hub.screen.whenApplied(cutoff);
      if (subscriber.cancelled || hub.disposed === true) {
        subscriber.onStop("exit");
        return;
      }
      const { data, offset } = hub.screen.serialize();
      hub.serializedBytes = byteLength(data);
      subscriber.snapshot({ data, offset });
      hub.subscribers.add(subscriber);
      // Consume the held bytes one at a time (shift, then write/send), so a `send` that throws
      // leaves the rest of `hold` for the finally to drain to the screen instead of losing them.
      while (hub.hold !== undefined && hub.hold.length > 0) {
        const chunk = hub.hold.shift()!;
        feedScreen(hub, chunk.data, chunk.seq);
        if (!subscriber.cancelled) subscriber.send(chunk.data);
      }
      counters.lastServeMs = Date.now() - startedAt;
      trace(`served ${hub.key} offset=${offset} bytes=${byteLength(data)}`, startedAt);
    } finally {
      // Whatever was held but not delivered must still reach the screen: `hub.received` already
      // covers it, so a later `whenApplied(cutoff)` would otherwise wait forever — a dead hub with
      // an attach queue that never drains. The happy path shifted `hold` empty (or left only what a
      // throw skipped), so nothing is written twice.
      for (const chunk of hub.hold ?? []) feedScreen(hub, chunk.data, chunk.seq);
      hub.hold = undefined;
    }
    // The page has its snapshot and the held bytes have been drained: a gap reprint can now run
    // without delaying the view, and its output reaches both the screen and the page.
    if (hub.needsReprint && !hub.exited) issueReprint(hub);
  } catch (error) {
    // A page this attach could not serve gets the exit, and the hub stays retryable. The attach
    // released the host listener on its own failure, so a later failure (serialize, send) must not
    // drop a healthy hub's listener.
    logFailure(`serving ${hub.key} failed`, error);
    hub.subscribers.delete(subscriber);
    subscriber.onStop("exit");
  } finally {
    hub.attachingPage = false;
    const queued = hub.queued;
    hub.queued = undefined;
    if (queued !== undefined) {
      if (hub.disposed !== true) {
        queuedNext = true;
        startServe(hub, queued);
      } else {
        queued.onStop("exit");
      }
    }
    // The session may have exited while the snapshot was serialized; its exit was deferred to
    // here, including the early return of a cancelled page.
    if (!queuedNext && hub.exited) finish(hub);
  }
};

/** Ask to serve a page. An attach already in flight (its snapshot is being serialized) queues the
 * newcomer — newest wins — instead of answering with a final `exit`, which the page would read as
 * the session being gone. */
const subscribe = (hub: Hub, subscriber: Subscriber): void => {
  if (hub.disposed === true) {
    subscriber.onStop("exit");
    return;
  }
  if (hub.attachingPage === true) {
    // The queued page is replaced by a newer one before it is ever served: that is a supersede,
    // not a session end, so it is told it can take the terminal back.
    hub.queued?.onStop("detached");
    hub.queued = subscriber;
    return;
  }
  startServe(hub, subscriber);
};

/** Create the server screen for a host window (idempotent) and start feeding it. Called when the
 * window is *opened*, not only when a page attaches: every screen is warm for the life of its
 * session, so a window with no page (a subagent, a command) captures its startup before the host
 * ring can evict it, and a page attaching later gets a serialize-and-send. */
export const ensureScreen = async (
  sessionId: string,
  incarnation: number,
  size: { readonly cols: number; readonly rows: number },
  keptOpen: KeptOpen,
): Promise<void> => {
  const client = await hostClient();
  const hub = hubFor(sessionId, incarnation, size, keptOpen);
  hub.desiredCols = size.cols;
  hub.desiredRows = size.rows;
  hub.screen.resize(size.cols, size.rows);
  watchExit(hub, client);
  // Attach at open, not on first view: the screen is fed from the start and stays warm until the
  // session exits.
  await ensureAttached(hub);
};

/** The grid of a screen rebuilt for a read when nothing recorded one: what windows open at. */
const UNKNOWN_GRID: Grid = { cols: 100, rows: 30 };

/** What a session shows now, as text, with up to `scrollback` rows above the screen; for an ended
 * one, what it last showed. Undefined when that is not kept.
 *
 * Only a look: it adds no subscriber, so a page stays attached, and it never resizes or reprints.
 * A session with no screen yet (the server restarted and no page has attached since) gets one, at
 * the grid its stored screen had, and it stays warm like any other. */
export const readScreen = async (
  session: { readonly id: string; readonly incarnation: number; readonly alive: boolean } & SessionEnd,
  scrollback: number,
  keptOpen: KeptOpen,
): Promise<ScreenText | undefined> => {
  const { id, incarnation } = session;
  const key = `${id}#${incarnation}`;
  if (!hubs.has(key)) {
    const ended = await endedScreenText(key, scrollback);
    if (ended !== undefined) return ended;
    if (!session.alive && !keptOpen(session)) return undefined;
  }
  const client = await hostClient();
  // Not `ensureScreen`: that sets the grid, and a page may have opened this screen meanwhile.
  const hub = hubFor(id, incarnation, snapshotOf(id, incarnation)?.grid ?? UNKNOWN_GRID, keptOpen);
  if (!hub.exited) {
    watchExit(hub, client);
    await ensureAttached(hub);
  }
  flushHub(hub);
  await hub.screen.whenApplied(hub.received);
  // The session may have ended while this waited, and taken its screen along.
  return hub.disposed === true ? endedScreenText(key, scrollback) : hub.screen.text(scrollback);
};

/** Hand back a session the socket drives, for a host session that already exists. Which session that is (the pane the page named, or the active window's active pane) is the
 * application's question; it resolves it, refusing a pane that is gone, before calling this. Async
 * so the host can be reached before the upgrade. */
export const openSession = async (
  sessionId: string,
  size: { readonly cols: number; readonly rows: number },
  keptOpen: KeptOpen,
): Promise<TerminalSession> => {
  const unavailable = terminalUnavailable();
  if (unavailable !== undefined) throw new Error(unavailable);
  const client = await hostClient();
  // A window created before a page attached (a new tab, a subagent window) was opened at a
  // default size. Set the pty to the size the page actually has before anything is drawn into it,
  // or the shell wraps and backspaces on a grid the screen does not match.
  await client.resize(sessionId, size.cols, size.rows).catch(() => undefined);
  const entry = (await client.list()).find((candidate) => candidate.id === sessionId);
  const incarnation = entry?.incarnation ?? 0;
  // Idempotent: the screen already exists for a window `windows.ts` opened (and is attached); it
  // is created here only for a window this route started itself.
  await ensureScreen(sessionId, incarnation, size, keptOpen);
  const hub = hubFor(sessionId, incarnation, size, keptOpen);
  let subscriber: Subscriber | undefined;
  return {
    sessionId,
    incarnation: hub.incarnation,
    attach: (send, snapshot, onStop) => {
      if (subscriber !== undefined) return; // one live client per session (module comment)
      subscriber = { send, snapshot, onStop, cancelled: false };
      subscribe(hub, subscriber);
    },
    write: (data) => {
      void client.write(sessionId, data);
    },
    resize: (cols, rows) => {
      hub.desiredCols = cols;
      hub.desiredRows = rows;
      void client.resize(sessionId, cols, rows);
      hub.screen.resize(cols, rows);
    },
    kill: () => {
      if (subscriber === undefined) return;
      // The page may leave before its attach finished (its snapshot may still be serializing):
      // mark it cancelled so `serve` drops it instead of adding a ghost subscriber that pins the
      // screen and parses forever.
      subscriber.cancelled = true;
      hub.subscribers.delete(subscriber);
      if (hub.queued === subscriber) hub.queued = undefined;
      subscriber = undefined;
      // The last page leaving leaves the screen and the host listener: the screen belongs to the
      // session, not to the page, and stays warm until the session exits.
    },
  };
};

/** Drop every hub and screen. The host and its shells live on; the tests reset with this. */
export const closeAttachments = (): void => {
  for (const hub of hubs.values()) {
    detachHost(hub);
    hub.subscribers.clear();
    hub.disposed = true;
    hub.screen.dispose();
  }
  for (const key of [...hubs.keys()]) removeHub(key);
  clearEndedScreens();
  reprintEpoch += 1;
  resetCounters();
  resetSweepTrace();
};
