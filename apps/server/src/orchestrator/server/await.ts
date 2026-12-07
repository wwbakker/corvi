/**
 * The orchestrator's wait: park until its status is no longer the one it last read.
 *
 * `since` is the revision of that read. Given, an answer that already differs is returned at
 * once, so nothing that happened between the read and the wait is missed; absent, the wait
 * answers when the status changes from what it is at the call.
 *
 * The status is folded from several sources, and the wait re-reads when one of them has news:
 * something announces changes, feedback or windows (`onAnnounce`: an agent's status flipping says
 * `windows`, a settings write says `feedback`), or the clock reaches the next edge the last read
 * named (a cooldown or a start grace ending). Some inputs have no news at all (a session that
 * dies, a change file edited by hand, a reporter that stops heartbeating, whose `working` goes
 * stale after a minute), so a slow safety re-read catches them. At the horizon it answers `timeout`: the cue to check in and wait again.
 */
import { Effect } from "effect";

import type { CorviError } from "@corvi/contracts/errors";
import type { OrchestratorAwaitResultDto } from "@corvi/contracts/orchestrator";

import { onAnnounce } from "../../capabilities/bus.ts";
import type { EventName } from "../../capabilities/watch.ts";
import { workspaceById, type Workspace } from "../../workspace/server/index.ts";
import { orchestratorReading } from "./status.ts";

/** How long a wait parks before answering `timeout`. Read per call, so a test can shorten it. */
const horizonMs = (): number => Number(process.env.CORVI_ORCHESTRATOR_AWAIT_MS) || 300_000;

/** How often a parked wait re-reads with no news, for the inputs that make none. */
const recheckMs = (): number => Number(process.env.CORVI_ORCHESTRATOR_RECHECK_MS) || 15_000;

/** The announcements that can move the status: its entries and settings, its changes, and the
 * windows its changes' agents run in. */
const newsworthy: ReadonlySet<EventName> = new Set(["feedback", "changes", "windows"]);

/** The workspace re-read by id, or the one given when it is no longer configured. */
const currentWorkspace = (workspace: Workspace): Workspace => {
  const now = workspaceById(workspace.id);
  return now.id === workspace.id ? now : workspace;
};

/** One wait's ear for news. `heard` completes at the first news since it last completed (at
 * once if some came while nobody was listening), so a burst during a read costs one more read,
 * not one per event. */
type Ear = { readonly heard: Effect.Effect<void>; readonly close: Effect.Effect<void> };

const listen: Effect.Effect<Ear> = Effect.sync(() => {
  let pending = false;
  let wake: (() => void) | undefined;
  const poke = (): void => {
    pending = true;
    wake?.();
  };
  const off = onAnnounce((event) => {
    if (newsworthy.has(event)) poke();
  });
  const heard = Effect.callback<void>((resume) => {
    const take = (): void => {
      pending = false;
      wake = undefined;
      resume(Effect.void);
    };
    if (pending) return take();
    wake = take;
    return Effect.sync(() => {
      wake = undefined;
    });
  });
  const close = Effect.sync(() => {
    off();
    wake = undefined;
  });
  return { heard, close };
});

export const awaitStatusChange = (
  workspace: Workspace,
  since?: string,
): Effect.Effect<OrchestratorAwaitResultDto, CorviError> =>
  // Listen before the first read: news that comes after it wakes the wait, and news from before
  // it is in what it reads (`waiters.ts`'s subscribe, then read, then wait).
  Effect.acquireUseRelease(
    listen,
    (ear) =>
      Effect.gen(function* () {
        const deadline = Date.now() + horizonMs();
        const first = yield* orchestratorReading(workspace);
        const base = since ?? first.status.revision;
        let reading = first;
        for (;;) {
          const status = reading.status;
          if (status.revision !== base) return { outcome: "changed" as const, status };
          const now = Date.now();
          const remaining = deadline - now;
          if (remaining <= 0) return { outcome: "timeout" as const, status };
          const untilEdge =
            reading.nextEdgeAt === undefined ? remaining : Math.max(0, reading.nextEdgeAt - now);
          yield* Effect.raceFirst(ear.heard, Effect.sleep(Math.min(recheckMs(), untilEdge, remaining)));
          // The workspace as it is now, not as it was at the call: its own caps and cooldown are
          // in its settings, and a write to them (the Orchestrator tab's) is a change worth waking for.
          reading = yield* orchestratorReading(currentWorkspace(workspace));
        }
      }),
    (ear) => ear.close,
  );
