/**
 * Server-side cache: what the dashboard shows, kept between requests.
 *
 * Everything on a page that costs something — `gh`, `az`, a Jira query — is asked for again by the
 * overview, the dashboard and the summaries within seconds of each other. This is
 * stale-while-revalidate: an answer that is old enough to doubt is still handed over at once,
 * and a refresh runs behind it, so a page paints from what was true a moment ago rather than
 * waiting for what is true now.
 *
 * Two rules keep that honest, and they belong in the code rather than in a comment:
 *
 * - **The click that decides is live; the poll that orients is not.** `refreshReadiness` — what
 *   the complete dialog asks when it is clicked — and the merge itself always run live: a pull
 *   request that was approved ninety seconds ago is not a merge. The completion poll reads the
 *   shared display answer the cards already fill.
 * - **A failed refresh keeps the last good value.** A Jira that is down means "no news", not
 *   "no data".
 */

import { join } from "node:path";
import { cacheDir, env } from "@corvi/configuration/node";
import { mkdir } from "node:fs/promises";
import { Cause, Clock, Deferred, Effect, Exit, Option, pipe } from "effect";
import { fs } from "./effect/support.ts";
import { file, write } from "./files.ts";

type Entry = {
  /** When the value was produced. */
  at: number;
  value: unknown;
  /** A refresh in flight, shared by everyone who asks meanwhile. */
  work?: Deferred.Deferred<unknown, unknown>;
};

/** One cache: its own keys, its own file, its own lifetime. Constructed by the composition that
 * owns it (the server today keeps the default below; the runtime-ownership work moves it into a
 * Layer instance). */
export interface CacheStore {
  /** The cached value, refreshed when older than `ttl`: the first call for a key waits for the
   * work; every later one is instant, and pays only for a background refresh. Concurrent callers
   * share one run rather than starting several. */
  readonly swr: <T, E, R>(key: string, ttl: number, work: Effect.Effect<T, E, R>) => Effect.Effect<T, E, R>;
  /** Run the work now as the key's refresh and answer its outcome: a success becomes the cached
   * answer, a failure keeps the last good one. A refresh already running is superseded rather
   * than joined — it may have started before what this caller needs to see — and its outcome is
   * then not written back, so the newest read is the one that stays. For an answer that must not
   * come from the cache: what a decision is made on, or what a Refresh click asks for. */
  readonly revalidate: <T, E, R>(key: string, work: Effect.Effect<T, E, R>) => Effect.Effect<T, E, R>;
  /** The last good answer for the key, however old; none for a key never answered or whose
   * first read is still in flight. Runs, starts and joins nothing. */
  readonly held: <T>(key: string) => Effect.Effect<Option.Option<T>>;
  /** Milliseconds since this key was last produced; undefined when it was never asked for. */
  readonly ageOf: (key: string) => number | undefined;
  /** Forget everything under a prefix, for when an action has just made it wrong. */
  readonly invalidate: (prefix: string) => void;
  /** Forget everything; tests use it so one cannot pass on another's leftovers. */
  readonly clear: () => void;
  /** Restore what a previous run saved, minus anything too old to trust. */
  readonly load: () => Effect.Effect<number>;
  /** Write the cache out; a refresh in flight and a Map value are skipped. */
  readonly save: () => Effect.Effect<void>;
}

export const createCache = (): CacheStore => {
  const store = new Map<string, Entry>();

  /** The single-flight refresh: whoever asks first runs the work, everyone who arrives while it
   * runs awaits the same Deferred. A failure puts back what was there before — a CLI that fails
   * is news about the CLI, not about the work. The outcome is written back only while the stored
   * entry is still this refresh's own: an `invalidate` during the work means the answer it
   * produced has been superseded, and writing it back would serve that older answer again until
   * the ttl expired. If nothing took the key in the meantime the outcome is dropped entirely, and
   * the next caller pays for a run of its own. `supersede` starts a run of its own even while one
   * is in flight (`revalidate`), which makes the one in flight no longer the entry's own. */
  const refresh = <T, E, R>(
    key: string,
    work: Effect.Effect<T, E, R>,
    supersede: boolean,
  ): Effect.Effect<T, E, R> =>
    Effect.uninterruptibleMask((restore): Effect.Effect<T, E, R> =>
      Effect.gen(function* () {
        // Join or lead, decided and registered in one synchronous step: with a yield in between,
        // two readers of a cold key could both decide to lead, or a refresh could install an entry
        // from a snapshot an invalidate has since replaced.
        const role = yield* Effect.sync(
          ():
            | { readonly join: Deferred.Deferred<T, E> }
            | { readonly lead: Deferred.Deferred<T, E>; readonly found: Entry | undefined } => {
            const found = store.get(key);
            if (found?.work && !supersede) {
              return { join: found.work as unknown as Deferred.Deferred<T, E> };
            }
            const lead = Deferred.makeUnsafe<T, E>();
            store.set(key, {
              at: found?.at ?? 0,
              value: found?.value,
              work: lead as unknown as Deferred.Deferred<unknown, unknown>,
            });
            return { lead, found };
          },
        );

        if ("join" in role) {
          // One refresh per key, shared.
          const joined = yield* Effect.exit(restore(Deferred.await(role.join)));
          if (Exit.isSuccess(joined)) return joined.value;
          // The refresh was interrupted — its reader went away, which says nothing about the work —
          // so this reader runs one of its own rather than inheriting the interruption. Its own
          // interruption, if that is what ended the wait, ends the retry at once: `restore` makes
          // it interruptible again.
          if (Cause.hasInterruptsOnly(joined.cause)) return yield* restore(refresh(key, work, false));
          return yield* Effect.failCause(joined.cause);
        }

        // Only the work is interruptible. The bookkeeping around it always runs, so an interrupted
        // reader still puts the entry back and settles the Deferred: otherwise everyone who asks
        // for the key afterwards waits on a refresh nobody will finish.
        const { lead: inFlight, found } = role;
        const outcome = yield* Effect.exit(restore(work));
        // Still ours: nothing invalidated, replaced or forgot the entry while the work ran.
        const ours = (): boolean => store.get(key)?.work === inFlight;
        if (Exit.isSuccess(outcome)) {
          // The timestamp is read before the check, so no reschedule can slip between deciding the
          // entry is ours and writing it — there is no yield after `ours()`.
          const at = yield* Clock.currentTimeMillis;
          if (ours()) store.set(key, { at, value: outcome.value });
          // Everyone who joined mid-flight gets the same answer.
          yield* Deferred.done(inFlight, outcome);
          return outcome.value;
        }
        // Keep what we had; with nothing to fall back on, the entry is gone and the failure is the
        // answer. A replaced entry is left alone for the same reason as above.
        if (ours()) {
          // `at === 0` is a first read still in flight that this one superseded: nothing to keep.
          if (found && found.at !== 0) store.set(key, { at: found.at, value: found.value });
          else store.delete(key);
        }
        // Everyone who joined mid-flight gets the same failure — or, for an interruption, runs
        // the work again themselves.
        yield* Deferred.done(inFlight, outcome);
        return yield* Effect.failCause(outcome.cause);
      }),
    );

  const swr = <T, E, R>(key: string, ttl: number, work: Effect.Effect<T, E, R>): Effect.Effect<T, E, R> =>
    Effect.gen(function* () {
      const found = store.get(key);

      // Nothing to serve yet — never asked, or a first run still in flight — so this one waits.
      // `at === 0` is that first run: the entry exists only to hold the shared Deferred.
      if (!found || found.at === 0) return yield* refresh(key, work, false);

      // Time comes from Effect's `Clock`, not the wall clock, so a test can drive staleness
      // without sleeping. Under the default clock this is `Date.now()`.
      if ((yield* Clock.currentTimeMillis) - found.at >= ttl) {
        // Stale: hand over what we had and let the refresh run behind it, on a fiber of its own —
        // a daemon, so it outlives this request. `Effect.exit` makes the fiber infallible: the
        // refresh's failure is news about the CLI, not about the page, and never reaches the
        // value served here. Only while the entry is still the one found stale: by the time the
        // fiber runs, another reader's refresh may have replaced it, and asking again would pay
        // for an answer that is already fresh.
        yield* Effect.forkDetach(
          Effect.exit(
            Effect.suspend(() =>
              store.get(key) === found ? Effect.asVoid(refresh(key, work, false)) : Effect.void,
            ),
          ),
        );
      }
      return found.value as T;
    });

  /** Milliseconds since this key was last produced; undefined when it was never asked for.
   * Meant for showing how old an answer is, which is what makes serving stale data honest. */
  // Synchronous by contract — a read of the cache's own state; there is no async work for an
  // Effect to wrap. It therefore stays on the wall clock: only the staleness *decisions* read
  // Effect's `Clock`, so a TestClock can drive them; a human reading an age wants real elapsed
  // time.
  const ageOf = (key: string): number | undefined => {
    const found = store.get(key);
    return found ? Date.now() - found.at : undefined;
  };

  // Synchronous by contract (callers fire-and-forget it mid-request); nothing for an Effect to
  // wrap.
  const invalidate = (prefix: string): void => {
    for (const key of store.keys()) if (key.startsWith(prefix)) store.delete(key);
  };

  // Synchronous by contract: beforeEach in the tests calls it without await.
  const clear = (): void => {
    store.clear();
  };

  /*
   * Across restarts as well, because restarting is normal: `bun --hot` keeps module state, but a
   * real restart would otherwise blank every page for the six seconds it takes the CLIs to answer.
   * What is loaded from disk is stale by definition — it refreshes on the first request that wants
   * it, which is exactly what stale-while-revalidate is for.
   */

  const cacheFile = (): string => process.env[env("CACHE")] ?? join(cacheDir(), "state.json");

  /** Older than this and it is not worth restoring: a page painted from yesterday's builds is
   * worse than a page that waits. */
  const RESTORE_MAX_AGE = 6 * 60 * 60_000;

  /** Restores what a previous run saved, minus anything too old to trust. */
  const load = (): Effect.Effect<number> =>
    Effect.gen(function* () {
      type Stored = Record<string, { at: number; value: unknown }>;
      const stored = yield* pipe(
        fs<Stored>(() => file(cacheFile()).json()),
        // A missing or unreadable cache file is a cold cache, not an error.
        Effect.catchDefect(() => Effect.succeed(null as Stored | null)),
      );
      if (!stored) return 0;
      let restored = 0;
      // The same `Clock` as the freshness check, so restore aging is controllable in tests too.
      const now = yield* Clock.currentTimeMillis;
      for (const [key, entry] of Object.entries(stored)) {
        if (now - entry.at > RESTORE_MAX_AGE) continue;
        store.set(key, { at: entry.at, value: entry.value });
        restored++;
      }
      return restored;
    });

  /** Writes the cache out. A refresh in flight has nothing to save yet, and Maps do not survive
   * JSON — both are skipped. */
  const save = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      const plain: Record<string, { at: number; value: unknown }> = {};
      for (const [key, entry] of store.entries()) {
        if (entry.at === 0 || entry.value instanceof Map) continue;
        plain[key] = { at: entry.at, value: entry.value };
      }
      yield* fs(() => mkdir(join(cacheFile(), ".."), { recursive: true }).then(() => undefined));
      yield* fs(() => write(cacheFile(), JSON.stringify(plain)).then(() => undefined));
    });

  const revalidate = <T, E, R>(key: string, work: Effect.Effect<T, E, R>): Effect.Effect<T, E, R> =>
    refresh(key, work, true);

  const held = <T>(key: string): Effect.Effect<Option.Option<T>> =>
    Effect.sync(() => {
      const found = store.get(key);
      return found && found.at !== 0 ? Option.some(found.value as T) : Option.none();
    });

  return { swr, revalidate, held, ageOf, invalidate, clear, load, save };
};
