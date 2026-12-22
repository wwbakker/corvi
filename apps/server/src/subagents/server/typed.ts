/**
 * Turn delivery for a subagent whose relay is its pane (`turnsTypedIntoPane`: claude and agy). pi's
 * and opencode's relays run inside the harness and ask for the next message (`corvi subagent next`);
 * claude and agy have no in-process API, so the server is that half of the relay: it claims the
 * next inbound message exactly as `next` would, and types it into the pane. The other half is the
 * harness's `Stop` hook, which relays the settled turn back (`corvi subagent turn`), and so wakes
 * the next delivery.
 *
 * Only one message is ever in flight: the claim refuses while one is, and only a relayed reply (or
 * a claim that never reached the program, released) clears it, so two deliveries cannot type over each
 * other. A launch takes the first message on its command line (`launchPrompt`), because a program
 * that has only just started can lose what is typed before it reads input; after that, every
 * moment something may have become deliverable calls `deliverTyped`: a message sent, a turn
 * settled, the reporter saying the session waits (a turn of the user's own, or the reporter's lag,
 * may have held a message back). A window that opened without a message and has not reported may
 * still be starting, so a message for it waits until it is `STARTUP_MS` old. A pane that waits on
 * a prompt of its own (a permission prompt) gets nothing typed: the return would answer the
 * prompt. Its message stays pending until the pane reports waiting at its own prompt again.
 *
 * A claim names the window it was delivered to (`inFlightWindow`), so a turn whose window is gone
 * is told from one still running (`claimIsStale`). The server sees a turn settle before the
 * reporter can say so, and marks the window waiting at once (`markSettled`). Delivery is
 * best-effort: a failure is logged, never the failure of the request that prompted it.
 */
import { Effect, FiberSet, type Scope } from "effect";

import { typedTurn } from "@corvi/agents/harness";
import { turnsTypedIntoPane } from "../../harnesses/server/implementation.ts";
import { claimInbound, readInstance, releaseClaim } from "@corvi/agents/node";
import type { Change } from "@corvi/changes/record";
import { changeDir, readChange } from "../../change/server/index.ts";
import { markState, onWaiting, typeIntoSession } from "../../terminals/server/index.ts";
import { asOnHome } from "../../workers/server/homes.ts";
import { SubagentPresence } from "./presence.ts";

/** The `inFlightWindow` of a claim made for a launch, before its window exists. */
export const LAUNCHING = "";

/** Whether a typed harness's in-flight turn belongs to a window that is gone: nothing will ever
 * settle it, so a new message may take its place (Continue). A turn still launching is not. */
export const claimIsStale = (
  record: { readonly inFlight?: number; readonly inFlightWindow?: string },
  live: { readonly window: string; readonly windowId: string } | undefined,
): boolean => {
  if (record.inFlight === undefined || record.inFlightWindow === LAUNCHING) return false;
  if (live === undefined) return true;
  return (
    record.inFlightWindow !== undefined &&
    record.inFlightWindow !== live.windowId &&
    record.inFlightWindow !== live.window
  );
};

const logged =
  (id: string, what: string) =>
  (failure: { readonly message: string }): Effect.Effect<void> =>
    Effect.sync(() => console.error(`subagent ${id}: ${what} failed: ${failure.message}`));

/** How long after its window opened a subagent that has not reported is taken to be ready for
 * typing. agy reads input well within it (measured with agy 1.5.22: under half a second), and
 * claude keeps what is typed while it starts (measured with claude 2.1.337: a message typed 0.3
 * seconds after launch). */
const STARTUP_MS = 2_000;

/** How long a window that opened at `openedAt` is still starting, at `now`: 0 once it is not. */
export const startingFor = (openedAt: string | undefined, now: number): number => {
  const at = openedAt === undefined ? NaN : Date.parse(openedAt);
  return Number.isFinite(at) ? Math.max(0, at + STARTUP_MS - now) : 0;
};

/** Type the subagent's next inbound message into its pane, when it runs a harness whose turns are
 * typed, its window is live, it is not working or blocked on a prompt, and a message is waiting. `settled` says the call
 * comes from a turn that just settled: the program is running and reading, whatever the reporter last
 * said. */
export const deliverTyped = (
  change: Change,
  id: string,
  options: { readonly settled?: boolean } = {},
): Effect.Effect<void, never, SubagentPresence> =>
  Effect.gen(function* () {
    const presence = yield* SubagentPresence;
    const settled = options.settled === true;
    const dir = changeDir(change);
    const record = yield* readInstance(dir, id);
    if (record === null || !turnsTypedIntoPane(record.harness)) return;
    let live = (yield* presence.live(change.id)).get(id);
    if (live === undefined || live.agentBlocked === true) return;
    if (live.agentStatus === "working" && !settled) return;
    if (live.agentStatus === undefined && !settled) {
      const openedAt = record.log.findLast((entry) => entry.kind === "opened")?.at;
      const wait = startingFor(openedAt, Date.now());
      if (wait > 0) {
        yield* Effect.sleep(wait);
        // The window may have started a turn, closed or been replaced while it was starting.
        const now = (yield* presence.live(change.id)).get(id);
        if (now === undefined || now.window !== live.window) return;
        if (now.agentStatus === "working" || now.agentBlocked === true) return;
        live = now;
      }
    }
    const claimed = yield* claimInbound(dir, id, new Date().toISOString(), undefined, live.windowId);
    if (claimed.status !== "message") return;
    const window = live.window;
    yield* typeIntoSession(window, typedTurn(asOnHome(change.id, claimed.message.body))).pipe(
      // Not typed, not in flight: the message is pending again for the next delivery.
      Effect.tapError(() =>
        releaseClaim(dir, id, claimed.message.number, new Date().toISOString()).pipe(
          Effect.asVoid,
          Effect.catch(logged(id, "releasing the claim")),
        ),
      ),
    );
  }).pipe(Effect.catch(logged(id, "typing the next message")));

/** The settle the server just recorded, marked on the window: the program is idle at its prompt. */
export const markSettled = (change: Change, id: string): Effect.Effect<void, never, SubagentPresence> =>
  Effect.gen(function* () {
    const presence = yield* SubagentPresence;
    const live = (yield* presence.live(change.id)).get(id);
    if (live !== undefined) yield* Effect.promise(() => markState(live.window, "waiting"));
  }).pipe(Effect.catch(logged(id, "marking the settled turn")));

/** While the app runs: a reporter that says a subagent waits may have held a message back (a turn
 * of the user's own, or the reporter's lag after a settle), so deliver it then. Scoped: the
 * subscription and every delivery it started end with the scope. */
export const watchWaitingSubagents: Effect.Effect<void, never, Scope.Scope | SubagentPresence> = Effect.gen(
  function* () {
    const run = yield* FiberSet.makeRuntime<SubagentPresence, void, never>();
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        onWaiting((report) => {
          const subagentId = report.subagentId?.trim();
          if (report.owner?.role !== "change" || subagentId === undefined || subagentId === "") return;
          const changeId = report.owner.changeId;
          run(
            Effect.gen(function* () {
              const change = yield* readChange(changeId);
              if (change !== null) yield* deliverTyped(change, subagentId);
            }).pipe(Effect.catch(logged(subagentId, "delivering after a waiting report"))),
          );
        }),
      ),
      (stop) => Effect.sync(stop),
    );
  },
);
