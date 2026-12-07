/** Telling a change's agent that its inbox has something to read, by typing one line into the
 * pane that asked.
 *
 * The other way an agent hears of it is the notice its next Corvi tool call ends with; this is for
 * the agent that has stopped and would make no such call. A line is typed only into a pane that
 * is known to sit at its prompt (`idleAtPrompt`): a working pane is told when its reporter next
 * says it waits, and a pane blocked on a permission prompt is left alone, because the typed
 * return would answer the prompt. Only harnesses whose turns Corvi already types (Claude Code,
 * agy) are typed into. The others (pi, opencode) take their turns from their extension, so there
 * the extension asks for the line (`nextNotice`, a long poll) and submits it itself; the rule for
 * when is the same.
 *
 * An item is told about once (`notifiedAt`), marked before the line is typed: a line typed twice
 * would start two turns, while one that failed to type is still read on the next tool call.
 * Best-effort throughout: a failure is logged, never the failure of the request behind it. */
import { Effect, FiberSet, Schema, type Scope } from "effect";

import { turnsTypedIntoPane, typedTurn } from "@corvi/agents/harness";
import { Harness } from "@corvi/contracts/harness-profiles";
import type { Change } from "@corvi/changes/record";
import {
  INBOX_LONG_POLL_SECONDS,
  INBOX_READ_WITH,
  unreadNotice,
  type InboxNextDto,
  type QuestionSessionDto,
} from "@corvi/contracts/questions";

import { messageOf } from "../../capabilities/effect/support.ts";
import { readChange } from "../../change/server/index.ts";
import {
  agentOfSession,
  idleAtPrompt,
  markState,
  onWaiting,
  typeIntoSession,
} from "../../terminals/server/index.ts";
import { askersToNotify } from "../model.ts";
import { claimUnnotified, readQuestionsFile, type QuestionsFailure } from "./store.ts";

const logged =
  (change: string, what: string) =>
  (failure: { readonly message: string }): Effect.Effect<void> =>
    Effect.sync(() => console.error(`questions of ${change}: ${what} failed: ${failure.message}`));

/** The longest `inbox next` parks. `CORVI_INBOX_POLL_MS`, read per call, shortens it for a test. */
const longPollMs = (): number => Number(process.env.CORVI_INBOX_POLL_MS) || INBOX_LONG_POLL_SECONDS * 1000;

/** The extensions parked in `nextNotice`, by session: woken when there may be something to hand
 * them (answers were sent, or their pane said it waits). */
const parked = new Map<string, Set<() => void>>();

const wake = (sessionId: string): void => {
  for (const resume of parked.get(sessionId) ?? []) resume();
};

/** Park until this session is woken. Registered when the effect is built, so a wake between the
 * caller's check and its wait is not lost. */
const park = (sessionId: string): { readonly woken: Effect.Effect<void>; readonly leave: () => void } => {
  let resume: () => void = () => {};
  const woken = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const waiters = parked.get(sessionId) ?? new Set();
  parked.set(sessionId, waiters);
  waiters.add(resume);
  return {
    woken: Effect.promise(() => woken),
    leave: () => {
      waiters.delete(resume);
      if (waiters.size === 0) parked.delete(sessionId);
    },
  };
};

const isHarness = Schema.is(Harness);

/** A question to the terminal host, whose failure (a host that is restarting) is a failure to
 * log like any other here, not a defect. */
const asked = <A>(ask: () => Promise<A>): Effect.Effect<A, { readonly message: string }> =>
  Effect.tryPromise({ try: ask, catch: (cause) => ({ message: messageOf(cause) }) });

const typedInto = (sessionId: string): Effect.Effect<boolean, { readonly message: string }> =>
  Effect.map(
    asked(() => agentOfSession(sessionId)),
    (agent) => agent !== undefined && isHarness(agent) && turnsTypedIntoPane(agent),
  );

/** Tell every asker of this change that sits at its prompt about its unread items. `only` limits
 * it to one session: the one that just said it waits. */
export const pushUnread = (change: Change, only?: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const file = yield* readQuestionsFile(change);
    for (const { session } of askersToNotify(file)) {
      if (only !== undefined && session.sessionId !== only) continue;
      if (!(yield* typedInto(session.sessionId))) {
        // Not a harness Corvi types into: its extension, parked in `nextNotice`, submits the
        // notice itself. Wake it; it claims what there is.
        wake(session.sessionId);
        continue;
      }
      if (!(yield* asked(() => idleAtPrompt(session.sessionId, session.incarnation)))) continue;
      // The file above only said whom to look at. What is typed is what this claim got: another
      // push, or the agent reading its inbox, may have been first.
      const notice = unreadNotice(yield* claimUnnotified(change, session), INBOX_READ_WITH);
      if (notice === undefined) continue;
      yield* typeIntoSession(session.sessionId, typedTurn(notice)).pipe(
        // The turn has begun, whatever its reporter has said so far: a second push is held back.
        Effect.andThen(asked(() => markState(session.sessionId, "working"))),
        Effect.catch(logged(change.id, "typing the inbox notice")),
      );
    }
  }).pipe(Effect.catch(logged(change.id, "telling the agent about its inbox")));

/** A harness extension's half, for the harnesses Corvi does not type into (pi, opencode): the
 * notice to submit as a turn of its own session, once that session sits idle at its prompt with
 * unread answers it was not told about. Parks until then, at most the long poll; `none` after it,
 * and the extension asks again. A notice is claimed before it is answered, so it is handed out
 * once: one the extension then fails to submit is still read on the agent's next tool call. */
export const nextNotice = (
  change: Change,
  session: QuestionSessionDto,
): Effect.Effect<InboxNextDto, QuestionsFailure> =>
  Effect.gen(function* () {
    const deadline = Date.now() + longPollMs();
    for (;;) {
      // Park before looking: a wake that comes while this looks is then not lost.
      // Acquired and released as one: an interruption (an extension that hangs up) can never
      // land between the registration and the finalizer that removes it.
      const step = yield* Effect.acquireUseRelease(
        Effect.sync(() => park(session.sessionId)),
        (waiting) =>
          Effect.gen(function* () {
            const idle = yield* asked(() => idleAtPrompt(session.sessionId, session.incarnation)).pipe(
              Effect.catch(() => Effect.succeed(false)),
            );
            if (idle) {
              // Uninterruptible: an extension that hangs up lands at the park below, never inside
              // this locked read-modify-write (an interrupted fiber gives the lock back while its
              // write still runs, and could then overwrite answers written after it).
              const claimed = yield* Effect.uninterruptible(claimUnnotified(change, session));
              const notice = unreadNotice(claimed, INBOX_READ_WITH);
              if (notice !== undefined) return { status: "notice" as const, text: notice };
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) return { status: "none" as const };
            const woken = yield* waiting.woken.pipe(Effect.timeoutOption(remaining));
            return woken._tag === "None" ? { status: "none" as const } : undefined;
          }),
        (waiting) => Effect.sync(waiting.leave),
      );
      if (step !== undefined) return step;
    }
  });

/** While the app runs: a pane that says it waits may have unread answers sent while it worked,
 * so tell it then. Scoped: the subscription and every push it started end with the scope. */
export const watchWaitingAskers: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime<never, void, never>();
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      onWaiting((report) => {
        // An orchestrator's pane has no change inbox to push.
        if (report.owner?.role !== "change") return;
        const changeId = report.owner.changeId;
        run(
          Effect.gen(function* () {
            const change = yield* readChange(changeId);
            if (change !== null) yield* pushUnread(change, report.sessionId);
          }).pipe(Effect.catch(logged(changeId, "telling a waiting pane about its inbox"))),
        );
      }),
    ),
    (stop) => Effect.sync(stop),
  );
});
