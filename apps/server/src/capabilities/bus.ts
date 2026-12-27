import { createHash } from "node:crypto";
import { type Duration, Effect, Fiber } from "effect";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import type { NoticeDto } from "@corvi/contracts/event-log";
import type { EventNameDto, SourceEventDto, StreamEventDto } from "@corvi/contracts/events";
import { toldByWindows } from "../event-log/server/notify.ts";
import { isAtDesk, lastUse } from "./desk.ts";
import { runRoute } from "./effect/run.ts";
import { guard, json } from "./web.ts";
import { forgetWatchedNews, watch } from "./watch.ts";

/**
 * One connection that says when something changed, instead of every page asking whether it has.
 *
 * The navigation column asked for the terminal windows every 1.5 seconds, the overview asked for
 * the changes every 30, and each open page did it separately — against a browser limit of six
 * connections per origin, which is why the dashboard's widgets have to be unmounted when a
 * terminal is on screen. One `EventSource` replaces all of that: the server watches once and
 * tells whoever is listening.
 *
 * This module is the transport: the connections, the heartbeat, and the ref-count that starts
 * the watch while anyone is listening and stops it when nobody is. What is watched, and what
 * counts as news, lives in `./watch.ts`.
 */

type Client = {
  send: (event: StreamEventDto, data: string) => void;
  notice: (notice: NoticeDto) => void;
};

const clients = new Set<Client>();

/**
 * A colon-comment down the wire now and then, which an EventSource ignores.
 *
 * Not politeness: a connection with nothing on it is an idle connection, and Bun closes those
 * after ten seconds. The browser reconnects, so it half-works — a stream that drops and comes
 * back every ten seconds all day, logging `request timed out` each time.
 */
const HEARTBEAT = "5 seconds";

/** The same for a stream of notices alone. A sleeping phone wakes for each one, so it is only often
 * enough to notice a connection that died. */
const NOTICES_HEARTBEAT = "1 minute";

/** What happened is in the event log, and found by the watch, within this time: both look now and then
 * (every 5 seconds for a terminal that ended), and the log is written from a queue. */
const LOGGED_WITHIN_MS = 10_000;

/** The watch's fiber, while anyone is listening. Ref-counted by the client set: started when
 * the first client registers, interrupted when the last one is forgotten. */
let watcher: Fiber.Fiber<void, never> | undefined;

function startWatcher(): void {
  if (watcher) return;
  watcher = Effect.runFork(
    watch((news) => {
      if (news.event === "notify") sendNotice(news.notice);
      else broadcast(news.event);
    }),
  );
}

function stopWatcher(): void {
  if (!watcher) return;
  const fiber = watcher;
  watcher = undefined;
  // `Fiber.interruptFork` returns an Effect; running it is what actually cancels the fiber.
  Effect.runFork(Fiber.interrupt(fiber));
}

/** End every open stream and the watcher, for the server's shutdown: the application scope calls
 * this, so the watch stops looking at the disk and the windows before the process goes, rather
 * than when it is cut off. */
export function closeEvents(): void {
  for (const client of [...clients]) forget(client);
  stopWatcher();
}

const broadcast = (event: StreamEventDto, data = ""): void => tellAll((client) => client.send(event, data));

function tellAll(tell: (client: Client) => void): void {
  for (const client of clients) {
    try {
      tell(client);
    } catch {
      // Writing to a stream nobody is reading: the connection is gone, whatever we were told.
      forget(client);
    }
  }
}

/** One place, because a client that is not forgotten is a watcher that never stops. */
function forget(client: Client): void {
  if (!clients.delete(client)) return;
  if (clients.size === 0) stopWatcher();
}

/** Tell everyone that something changed, now rather than within a tick — and forget what the
 * watcher last saw, so its next look says whatever is true by then instead of deduplicating
 * against what this said.
 *
 * For the window registry it is a duty, not an optimisation: every window and pane announces from
 * the funnel that opens it (`openHostWindow`, `splitPaneAsync`), because the watcher compares
 * sampled states and a window created and gone inside one interval would never be mentioned — the
 * pages that had seen it would keep a tab for it for ever. The other watched events (`changes`,
 * `power`, `notify`) call it from the route that made them, so the page that asked does not wait
 * for the next look.
 */
export function announce(event: EventNameDto): void {
  forgetWatchedNews(event);
  broadcast(event);
}

/** Tell the pages something the user should hear of. They decide whether it is shown. */
export function sendNotice(notice: NoticeDto): void {
  tellAll((client) => client.notice(notice));
}

/** Re-emit a remote workspace's event on the local bus, under the one `source` name.
 *
 * The fan-in (`remote-events/`) is the only caller. Unlike `announce`, this does not touch the
 * local watcher's dedup state: the event describes another server's state, and saying it again on
 * the local watch would be a false local `changes`. */
export function announceFromSource(source: string, event: EventNameDto, data = ""): void {
  const envelope: SourceEventDto = { source, event, data };
  broadcast("source", JSON.stringify(envelope));
}

/** The availability owner's snapshot, whenever it changes.
 *
 * Not watched news: the owner is the source of truth, and the payload is the whole map so a
 * consumer applies it by `(instance, revision)` rather than by arrival order. The event carries
 * no credential — the owner publishes only source, state, generation and revision. */
export function announceAvailability(snapshot: RemoteAvailabilitySnapshotDto): void {
  broadcast("availability", JSON.stringify(snapshot));
}

/** One line of the stream: an event, or with no name a comment, which an EventSource ignores. */
type Push = (text: string) => void;

const eventText = (event: string, data: string): string => `event: ${event}\ndata: ${data}\n\n`;

/**
 * A stream that is a listener for as long as its client stays: `client` is what it is told,
 * `greeting` runs once it listens, and `ping` every `heartbeat`, which has to say something.
 *
 * The request is needed, not just its response: a closed tab is an *aborted request*, and the
 * stream's own `cancel` is not called for it. Without listening to the signal the client is
 * never forgotten, and the watcher keeps looking at the disk and at the windows twice a second for
 * browsers closed long ago. The abort listener and the client fiber's scope finalization both
 * forget the client, so either path alone is enough.
 */
const listen = (
  req: Request,
  stream: {
    readonly client: (push: Push) => Client;
    readonly greeting: (push: Push) => Effect.Effect<void>;
    readonly ping: (push: Push) => Effect.Effect<void>;
    readonly heartbeat: Duration.Input;
  },
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const encoder = new TextEncoder();
    let enqueue: ((chunk: Uint8Array) => void) | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        enqueue = (chunk) => controller.enqueue(chunk);
      },
      cancel() {
        fiber.interruptUnsafe(fiber.id);
      },
    });
    const push: Push = (text) => enqueue!(encoder.encode(text));
    const client = stream.client(push);

    // The client lives on a daemon fiber of its own, with a scope whose finalizer forgets it —
    // so interruption from any path (abort signal, stream cancel) always cleans up. The
    // heartbeat is this fiber's own loop, which is what keeps an idle timeout from closing a
    // stream that is quiet by nature.
    const fiber = yield* Effect.forkDetach(
      Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() => Effect.sync(() => forget(client)));
          clients.add(client);
          startWatcher();
          yield* stream.greeting(push);
          return yield* Effect.forever(
            Effect.gen(function* () {
              yield* Effect.sleep(stream.heartbeat);
              // Writing to a stream nobody is reading throws: the connection is gone, whatever we
              // were told, so forget the client and end this fiber's loop.
              yield* stream.ping(push).pipe(
                Effect.catchDefect(() => {
                  forget(client);
                  return Effect.interrupt;
                }),
              );
            }),
          );
        }),
      ),
    );
    req.signal.addEventListener("abort", () => {
      forget(client);
      fiber.interruptUnsafe(fiber.id);
    });

    return new Response(body, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        // Nothing between us and the browser, but a buffering proxy is exactly what would make
        // this look like it works and then not.
        "x-accel-buffering": "no",
        connection: "keep-alive",
      },
    });
  });

/** The stream itself: `GET /api/events`. */
export const events = (req: Request): Effect.Effect<Response> =>
  listen(req, {
    client: (push) => ({
      send: (event, data) => push(eventText(event, data)),
      notice: (notice) => push(eventText("notify", JSON.stringify(notice))),
    }),
    // Says the stream is open, and gives the browser something to receive: an EventSource
    // that has had nothing at all is indistinguishable from one that never connected. The
    // page refetches on open; the watcher's first look covers everything that moves after.
    greeting: (push) => Effect.sync(() => push(eventText("open", ""))),
    ping: (push) => Effect.sync(() => push(": ping\n\n")),
    heartbeat: HEARTBEAT,
  });

/** Whether a notice leaves Corvi's own window: `toast` is a message inside it. */
const isForDevice = (notice: NoticeDto): boolean => notice.level !== "toast";

/** A notice from the event log, and when what it tells happened, in milliseconds. */
export type MissedNotice = { readonly at: number; readonly notice: NoticeDto };

/** What tells two notices apart: one about a window says how it is now, whatever its words are. */
const subjectOf = (notice: NoticeDto): string => {
  const { kind, label, note, window } = notice;
  const owner = notice.change ?? [notice.workspace, notice.project, notice.orchestrator === true];
  const subject =
    kind !== undefined && toldByWindows(kind) ? [owner, window] : [kind, owner, window, label, note];
  return createHash("sha256").update(JSON.stringify(subject)).digest("hex").slice(0, 12);
};

/** What one device was told. Everything until `since`, and after that each subject in `told` until the
 * time it was told of, in milliseconds. */
type Told = { since: number; readonly told: Map<string, number> };

/** As the id of a message, which the device gives back when it connects again. */
const toldText = ({ since, told }: Told): string =>
  [new Date(since).toISOString(), ...[...told].map(([subject, at]) => `${subject}@${at}`)].join(" ");

const toldOf = (text: string): Told => {
  const [since, ...told] = text.split(" ");
  return {
    // One that connects for the first time is told only what happens from now on.
    since: Date.parse(since!) || Date.now(),
    told: new Map(
      told.flatMap((entry) => {
        const [subject, at] = entry.split("@");
        return Number(at) > 0 ? [[subject!, Number(at)] as const] : [];
      }),
    ),
  };
};

/**
 * The notices alone, for a device that shows them itself with no page open: `GET /api/notices`.
 *
 * The event log is what counts: each ping, and each new connection, tells what is in it and was not told
 * yet (`missed`). A notice that is announced meanwhile is sent at once, so that nobody waits for a ping.
 * The id of a message holds what the device was told until then, and it gives the last one back
 * (`Last-Event-ID`): a phone loses its connection all day, and nothing is kept here for each device.
 *
 * While someone is at Corvi (`./desk.ts`) nothing is told, because its page shows it. It follows at a
 * ping, once nobody has used Corvi since: walking away looks like being there for the first minutes. A
 * remote workspace's notices are not passed on: the device is paired with this server.
 */
export const notices = (
  req: Request,
  missed: (since: Date) => Effect.Effect<readonly MissedNotice[]>,
  heartbeat: Duration.Input = NOTICES_HEARTBEAT,
): Effect.Effect<Response> => {
  const state = toldOf(req.headers.get("last-event-id") ?? "");
  /** What the log told, which the watch may find a moment later. */
  const fromLog = new Map<string, number>();
  const id = (): string => `id: ${toldText(state)}\n`;
  const tell = (push: Push, notice: NoticeDto): void => {
    state.told.set(subjectOf(notice), Date.now());
    push(id() + eventText("notify", JSON.stringify(notice)));
  };
  const catchUp = (push: Push): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (isAtDesk()) return;
      const until = Date.now() - LOGGED_WITHIN_MS;
      // What notified before the last use was seen there.
      const since = Math.max(state.since, lastUse() ?? 0);
      for (const { at, notice } of yield* missed(new Date(since))) {
        const subject = subjectOf(notice);
        if (!isForDevice(notice) || (state.told.get(subject) ?? 0) >= at) continue;
        tell(push, notice);
        fromLog.set(subject, Date.now());
      }
      state.since = Math.max(since, until);
      for (const [subject, at] of state.told) if (at <= state.since) state.told.delete(subject);
      for (const [subject, at] of fromLog) if (at <= until) fromLog.delete(subject);
    });
  return listen(req, {
    client: (push) => ({
      send: () => undefined,
      notice: (notice) => {
        if (!isForDevice(notice) || isAtDesk()) return;
        // Should this be a new one after all, then the log holds it, for the next ping.
        if (Date.now() - (fromLog.get(subjectOf(notice)) ?? 0) < LOGGED_WITHIN_MS) return;
        tell(push, notice);
      },
    }),
    greeting: (push) => Effect.map(catchUp(push), () => push(id() + eventText("open", ""))),
    ping: (push) => Effect.map(catchUp(push), () => push(`${id()}\n`)),
    heartbeat,
  });
};

/** Who is listening and whether the server is therefore looking. Exposed for the test that the
 * watcher stops: a process quietly polling the disk and the windows twice a second for a browser closed
 * this morning is the failure worth guarding against. */
export const watchState = (): { listeners: number; watching: boolean } => ({
  listeners: clients.size,
  watching: watcher !== undefined,
});

/**
 * The bus's HTTP surface. The stream and its two endpoints live together because the stream's
 * lifecycle is the bus's: a two-route table split from the watcher that backs it buys nothing.
 */
export const eventsRoutes = guard({
  // One connection that says when something changed, so no page has to keep asking. What is
  // pushed is the news, never the data: a page that hears "changes" asks for them.
  "/api/events": {
    GET: (req) => runRoute(events(req)),
  },

  // Whether the server is watching, and for how many pages. For the tests: nothing in the UI
  // asks, and nothing should.
  "/api/events/listeners": {
    GET: () => json(watchState()),
  },
});
