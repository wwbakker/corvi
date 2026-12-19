import { Effect, Exit, Filter, Option, Schedule, Stream } from "effect";
import { listChanges, readSidecar } from "../change/server/store.ts";
import { isFinished, PLAN_FILE } from "@corvi/changes/record";
import { WORKFLOW_FILE } from "@corvi/change-workflow/model";
import { textRevision } from "./files.ts";
import type { AttentionReason } from "@corvi/contracts/terminal";
import { allWindows, endedRuns } from "../terminals/server/index.ts";
import { runtimeConfig } from "../workspace/server/index.ts";

/**
 * What the server watches, and what it counts as news.
 *
 * The policy lives here, apart from the transport that pushes it (`./bus.ts`): which sources are
 * looked at, on what cadence, what counts as a change, and which transitions are worth telling
 * someone about. The transport owns the connections, the heartbeat and the ref-count that starts
 * and stops this.
 *
 * What is news is only ever the *name* of an event, never the data behind it: a page that hears
 * "changes" asks for them through the same cached routes, so a missed event costs a refresh
 * rather than a wrong screen. The one exception is `notify`, which carries the sentence a
 * notification shows — it has no route to re-read.
 */
export type EventName =
  | "changes"
  | "windows"
  | "notify"
  | "update"
  | "power"
  | "feedback"
  | "questions"
  | "browser"
  | "browser-reads";

export type News = { event: EventName; data?: string };

/** How often the server looks. Terminals change under your hands — a command finishes, an agent
 * starts waiting — so this is a fast cadence, paid once for everybody rather than once per open
 * page. */
const INTERVAL = Schedule.spaced("1.5 seconds");

/** What was last broadcast of each event, to say nothing when nothing happened. */
export type LastSaid = {
  /** Begin a look, before its read. The answer is called with what was read and says whether that
   * is news, remembering it. */
  readonly look: (event: EventName) => (payload: string) => boolean;
  /** Forget one event, so that the next look says it again. A look already begun may have read the
   * state from before, so it is not news and is not remembered: the next one would find that state
   * again and stay quiet, leaving the pages with what was announced in between. */
  readonly forget: (event: EventName) => void;
  readonly clear: () => void;
};

export const makeLastSaid = (): LastSaid => {
  // Forgetting replaces the entry, which is how a look that began before it can tell.
  const entries = new Map<EventName, { payload?: string }>();
  const entryOf = (event: EventName): { payload?: string } => {
    const entry = entries.get(event) ?? {};
    entries.set(event, entry);
    return entry;
  };
  return {
    look: (event) => {
      const entry = entryOf(event);
      return (payload) => {
        if (entries.get(event) !== entry || entry.payload === payload) return false;
        entry.payload = payload;
        return true;
      };
    },
    forget: (event) => void entries.delete(event),
    clear: () => entries.clear(),
  };
};

const lastSaid = makeLastSaid();

/** An action that changes the world itself says so at once; the next look would otherwise stay
 * quiet because it sees the same state the action just announced. */
export const forgetWatchedNews = (event: EventName): void => lastSaid.forget(event);

/** One channel of the watcher: read, drop consecutive duplicates (including consecutive failed
 * reads, which `Stream.changes` folds together), and say the event name when there is news.
 *
 * A read that fails — no host yet, a change being written as we look — is not news: it
 * arrives as `Option.none()`, which the stream drops, and the next tick will find it. */
const channel = (event: EventName, read: Effect.Effect<string, unknown>): Stream.Stream<News> =>
  Stream.fromEffectSchedule(
    Effect.gen(function* () {
      const isNews = lastSaid.look(event);
      const payload = Option.fromNullOr(yield* Effect.orElseSucceed(read, () => null));
      return Option.isSome(payload) && isNews(payload.value) ? Option.some({ event }) : Option.none();
    }),
    INTERVAL,
  ).pipe(
    // What counts as news was decided above, against the serialized state: two ticks that read
    // the same state both return None, and a second transition in a row is real news — a terminal
    // that came up within the watcher's first interval goes {} -> one window with no quiet tick
    // between, and a dedup on the event NAME would swallow it. See `watch` for the first-look
    // half of the same story.
    Stream.filterMap(Filter.fromPredicateOption((found: Option.Option<News>) => found)),
  );

/**
 * The windows tick: one windows read per interval, used for two things. The serialized read is the
 * `windows` event. The attention edges are computed against the previous successful read — keyed
 * by window id, because reordering the tabs changes indices and an index-keyed diff would
 * report a window that merely moved — and only the edge into "wants you" is news. The state
 * lives in the watcher run, like `lastSaid`: a fresh watcher only seeds the picture, so a server
 * that has just started (or a page that has just connected) does not announce every waiting
 * agent it finds, and nothing that happened while nobody listened is replayed.
 */
type Attention = {
  previous: Map<string, WantsYou>;
  seeded: boolean;
  /** The ended runs already seen, by session; undefined until the first successful read. */
  ended: ReadonlySet<string> | undefined;
};

/** What a window last said about wanting you: not at all, or why (`waiting` when it did not
 * say). */
export type WantsYou = "no" | AttentionReason | "waiting";

export const wantsYou = (window: { attention: boolean; attentionReason?: AttentionReason }): WantsYou =>
  window.attention ? (window.attentionReason ?? "waiting") : "no";

/** Whether going from `was` to `now` is news: the edge into wanting you, and also a finished turn
 * that turns into a question without working in between (a prompt that opens right after a
 * stop must not be silent). A window seen for the first time (`was` undefined) is not news. */
export const isAttentionEdge = (was: WantsYou | undefined, now: WantsYou): boolean =>
  was !== undefined && now !== "no" && (was === "no" || (now === "input" && was !== "input"));

const windowsNews = (state: Attention): Stream.Stream<News> =>
  Stream.fromEffectSchedule(
    Effect.gen(function* () {
      const isNews = lastSaid.look("windows");
      const read = yield* Effect.exit(allWindows());
      if (!Exit.isSuccess(read)) return []; // no host yet, or a read being written as we look
      const windows = read.value;
      const news: News[] = [];
      if (isNews(JSON.stringify(windows))) news.push({ event: "windows" });
      const seen = new Set<string>();
      for (const [change, list] of Object.entries(windows)) {
        for (const window of list) {
          const key = `${change}:${window.id}`;
          seen.add(key);
          const was = state.previous.get(key);
          const now = wantsYou(window);
          state.previous.set(key, now);
          if (state.seeded && isAttentionEdge(was, now)) {
            news.push({
              event: "notify",
              data: JSON.stringify({
                change,
                window: window.id,
                label: window.label,
                ...(window.note ? { note: window.note } : {}),
                ...(window.attentionReason ? { reason: window.attentionReason } : {}),
                sound: runtimeConfig().notificationSound,
              }),
            });
          }
        }
      }
      // A window that is gone forgets its state: one that comes back is new again, and may
      // notify again.
      for (const key of [...state.previous.keys()]) if (!seen.has(key)) state.previous.delete(key);
      state.seeded = true;
      // A run whose window closed with it has no window to raise an edge: its end is the news.
      const ended = yield* Effect.exit(endedRuns());
      if (Exit.isSuccess(ended)) {
        for (const run of ended.value) {
          if (state.ended === undefined || state.ended.has(run.session)) continue;
          news.push({
            event: "notify",
            data: JSON.stringify({
              change: run.change,
              window: run.window,
              label: run.label,
              note: "finished with exit code 0",
              closed: true,
              sound: runtimeConfig().notificationSound,
            }),
          });
        }
        state.ended = new Set(ended.value.map((run) => run.session));
      }
      return news;
    }),
    INTERVAL,
  ).pipe(Stream.flatMap((news) => Stream.fromIterable(news)));

/**
 * Watch the cheap, local things: the change files, and what the windows are. Neither costs a network
 * call, so this runs while anyone is connected and stops when nobody is. `sink` is the
 * transport's broadcast; the effect runs until it is interrupted.
 *
 * What was last seen is kept across looks but not across watchers: every run starts with an
 * empty map, so its own first look says whatever it finds — a page's own fetches can predate the
 * stream by the width of a session starting, and a swallowed first look would leave a page
 * sitting on stale state for ever. Always announcing costs one redundant refetch per watcher
 * start; the silence would cost a missing navigation column. The attention picture is seeded per
 * watcher for the same reason — and so nothing that happened while nobody was watching is
 * announced as if it just did.
 */
export const watch = (sink: (news: News) => void): Effect.Effect<void> =>
  Effect.gen(function* () {
    lastSaid.clear();
    yield* Stream.merge(
      channel(
        "changes",
        Effect.gen(function* () {
          const changes = yield* listChanges();
          // The plans ride along with the records: PLAN.md edited outside Corvi — by an agent or
          // an IDE — is news too, which is what keeps an open plan page from saving over it.
          // Finished changes are skipped: their plan is a record nothing writes.
          const live = changes.filter((c) => !isFinished(c));
          // So do the workflows: an agent's `workflow done` moves the page's graph and the sidebar's
          // badge even when it came from a CLI that is not this server's route.
          const revisions = yield* Effect.forEach(live, (c) =>
            Effect.zipWith(
              Effect.map(readSidecar(c.id, PLAN_FILE), textRevision),
              Effect.map(readSidecar(c.id, WORKFLOW_FILE), textRevision),
              (plan, workflow) => `${plan}:${workflow}`,
            ),
          );
          return JSON.stringify(changes) + "|" + revisions.join(",");
        }),
      ),
      windowsNews({ previous: new Map(), seeded: false, ended: undefined }),
    ).pipe(Stream.runForEach((news) => Effect.sync(() => sink(news))));
  });
