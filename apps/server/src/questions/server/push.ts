/** Telling a change's agent that its inbox has something to read, by typing one line into the
 * pane that asked.
 *
 * The other way an agent hears of it is the notice its next Corvi tool call ends with; this is for
 * the agent that has stopped and would make no such call. A line is typed only into a pane that
 * is known to sit at its prompt (`idleAtPrompt`): a working pane is told when its reporter next
 * says it waits, and a pane blocked on a permission prompt is left alone, because the typed
 * return would answer the prompt. Only harnesses whose turns Corvi already types (Claude Code,
 * agy) are typed into; the others hear of it through the notice.
 *
 * An item is told about once (`notifiedAt`), marked before the line is typed: a line typed twice
 * would start two turns, while one that failed to type is still read on the next tool call.
 * Best-effort throughout: a failure is logged, never the failure of the request behind it. */
import { Effect, FiberSet, Schema, type Scope } from "effect";

import { turnsTypedIntoPane, typedTurn } from "@corvi/agents/harness";
import { Harness } from "@corvi/contracts/harness-profiles";
import type { Change } from "@corvi/changes/record";
import { unreadNotice } from "@corvi/contracts/questions";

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
import { claimUnnotified, readQuestionsFile } from "./store.ts";

const logged =
  (change: string, what: string) =>
  (failure: { readonly message: string }): Effect.Effect<void> =>
    Effect.sync(() => console.error(`questions of ${change}: ${what} failed: ${failure.message}`));

/** How the typed line names the way to read the inbox: the tool, and the command beside it. */
const READ_WITH = "the Corvi inbox tool's read operation (`corvi inbox read`)";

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
      if (!(yield* typedInto(session.sessionId))) continue;
      if (!(yield* asked(() => idleAtPrompt(session.sessionId, session.incarnation)))) continue;
      // The file above only said whom to look at. What is typed is what this claim got: another
      // push, or the agent reading its inbox, may have been first.
      const notice = unreadNotice(yield* claimUnnotified(change, session), READ_WITH);
      if (notice === undefined) continue;
      yield* typeIntoSession(session.sessionId, typedTurn(notice)).pipe(
        // The turn has begun, whatever its reporter has said so far: a second push is held back.
        Effect.andThen(asked(() => markState(session.sessionId, "working"))),
        Effect.catch(logged(change.id, "typing the inbox notice")),
      );
    }
  }).pipe(Effect.catch(logged(change.id, "telling the agent about its inbox")));

/** While the app runs: a pane that says it waits may have unread answers sent while it worked,
 * so tell it then. Scoped: the subscription and every push it started end with the scope. */
export const watchWaitingAskers: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime<never, void, never>();
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      onWaiting((report) => {
        const changeId = report.change;
        if (changeId === undefined) return;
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
