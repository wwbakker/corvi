/**
 * Holding a change's agent back until its new worktrees are set up.
 *
 * Only the last act waits: everything that can refuse the start (the workflow, the harness, its
 * environment) has answered before `open` is called, so whoever asked hears of it at once. While a
 * setup (`onCreate`) script runs, the opening waits here; it goes ahead when every script has ended,
 * well or not, or at the limit, and the agent's workflow step then says what is not done.
 *
 * The user can end the wait first: open the agent now, or drop it.
 *
 * In memory only: a server that stops drops the starts it holds, and the change is there to start an
 * agent in by hand.
 */
import { Effect, Fiber } from "effect";

import type { Change } from "@corvi/changes/record";
import { isFinished } from "@corvi/changes/record";
import { env } from "@corvi/configuration/node";

import { announce } from "../../capabilities/bus.ts";
import { envNumber } from "../../capabilities/effect/support.ts";
import { readChange } from "../../change/server/index.ts";
import type { OpenHarnessWindow } from "../../harnesses/server/env.ts";
import { changeOwner, setupRuns } from "../../terminals/server/index.ts";

const DEFAULT_LIMIT_MS = 10 * 60_000;

/** The longest an agent waits for setup, from `CORVI_SETUP_WAIT_MS`: a script may never end. */
const limitFromEnv = (): number => envNumber(env("SETUP_WAIT_MS"), DEFAULT_LIMIT_MS, 0);

type Held = {
  /** Until the agent's window is about to open: while it can still be dropped. */
  waiting: boolean;
  fiber?: Fiber.Fiber<void>;
};

const held = new Map<string, Held>();

/** Whether an agent of this change is held, until its window is open: it is about to work. */
export const isAgentHeld = (changeId: string): boolean => held.has(changeId);

/** Whether the change's agent still waits for setup, so it can be started now or dropped. */
export const agentWaits = (changeId: string): boolean => held.get(changeId)?.waiting === true;

/** End the wait of a change's agent: the start that holds it opens its window now. */
export const startHeldNow = (changeId: string): Effect.Effect<void> =>
  Effect.sync(() => {
    const start = held.get(changeId);
    if (start !== undefined) start.waiting = false;
  });

/** Drop the agent that waits in a change. One whose window is already opening stays. */
export const dropHeldStart = (changeId: string): Effect.Effect<void> =>
  Effect.suspend(() => {
    const start = held.get(changeId);
    if (start?.waiting !== true || start.fiber === undefined) return Effect.void;
    start.waiting = false;
    return Fiber.interrupt(start.fiber);
  });

/** Drop every held start, for the server's shutdown. */
export const dropHeldStarts = (): void => {
  for (const { fiber } of held.values()) if (fiber !== undefined) Effect.runFork(Fiber.interrupt(fiber));
  held.clear();
};

export type HoldOptions = {
  readonly limitMs?: number;
  readonly pollMs?: number;
  /** Called once the window is open, whether or not it was held. */
  readonly onOpened?: () => void;
};

/** A read of whether a setup script of the change still runs. A read that fails is not an end; the
 * first one is logged, as it can hold the agent to the limit. */
const setupWatch = (change: Change): Effect.Effect<boolean> => {
  let logged = false;
  return setupRuns(changeOwner(change.id)).pipe(
    Effect.map((runs) => runs.some(({ state }) => state._tag === "Running")),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (!logged)
          console.error(`${change.id}: its agent waits, its setup is unreadable: ${String(error)}`);
        logged = true;
        return true;
      }),
    ),
  );
};

/** `open`, held back while the change is being set up. With nothing running it opens at once and
 * answers its window; held, it answers no window, and a failure to open later is logged. A change
 * holds one agent: a second start while one waits is that same start. */
export const openOnceSetUp =
  (
    change: Change,
    open: OpenHarnessWindow,
    { limitMs = limitFromEnv(), pollMs = 500, onOpened }: HoldOptions = {},
  ): OpenHarnessWindow =>
  async (...args) => {
    const stillRuns = setupWatch(change);
    if (!(await Effect.runPromise(stillRuns))) {
      const window = await open(...args);
      onOpened?.();
      return window;
    }
    if (held.has(change.id)) return "";
    const entry: Held = { waiting: true };
    const settled = Effect.gen(function* () {
      while (entry.waiting && (yield* stillRuns)) yield* Effect.sleep(pollMs);
    });
    const start = Effect.gen(function* () {
      yield* settled.pipe(Effect.timeoutOption(limitMs));
      entry.waiting = false;
      // Cancelled, completed or removed meanwhile: there is nothing left to work on. A record that
      // cannot be read says neither, so the agent starts as it was asked to.
      const now = yield* readChange(change.id).pipe(Effect.orElseSucceed(() => change));
      if (now === null || isFinished(now)) return;
      yield* Effect.promise(() => open(...args));
      onOpened?.();
    }).pipe(
      Effect.catchDefect((defect) =>
        Effect.sync(() =>
          console.error(`${change.id}: its agent did not start after setup: ${String(defect)}`),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          held.delete(change.id);
          announce("changes");
        }),
      ),
    );
    held.set(change.id, entry);
    entry.fiber = Effect.runFork(start);
    announce("changes");
    return "";
  };
