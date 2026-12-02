/** Completion, cancellation and reopening over the capabilities. */
import { Effect, Layer } from "effect";

import { isTerminal } from "@corvi/changes/rules";
import type { ChangeId } from "@corvi/contracts/changes";

import { makeLifecycleContext } from "./lifecycle-context.ts";
import { completeChangeWith } from "./lifecycle-complete.ts";
import { cancelChangeWith } from "./lifecycle-cancel.ts";
import { ChangeLifecycle, finishedReason, readinessFrom, type Readiness } from "./lifecycle-model.ts";

export {
  ChangeLifecycle,
  ChangeOperationInProgress,
  Issues,
  ProviderError,
  PullRequests,
  TerminalError,
  TerminalSessions,
  type Acknowledgement,
  type AcknowledgementCode,
  type Interface,
  type IssuesInterface,
  type LifecycleOutcome,
  type LifecycleReason,
  type LifecycleReasonCode,
  type OutstandingPullRequest,
  type PullRequestState,
  type PullRequestsInterface,
  type Readiness,
  type TerminalSessionsInterface,
} from "./lifecycle-model.ts";

export const layer = Layer.effect(
  ChangeLifecycle,
  Effect.gen(function* () {
    const context = yield* makeLifecycleContext;
    const { changes, links, record, completionAssessment, cancellationReasons, withOperation, mergeList } =
      context;

    const assessCompletion = Effect.fn("ChangeLifecycle.assessCompletion")(function* (
      changeId: ChangeId,
      options?: { readonly fresh?: boolean },
    ) {
      const change = yield* changes.getChange(changeId);
      if (isTerminal(change.phase))
        return { _tag: "Blocked", reasons: [finishedReason(change)], toMerge: [] } satisfies Readiness;
      const sourceLinks = yield* links.listRepositories(changeId);
      const { reasons, toMerge } = yield* completionAssessment(change, sourceLinks, options?.fresh ?? false);
      return readinessFrom(reasons, mergeList(change, toMerge));
    });

    const assessCancellation = Effect.fn("ChangeLifecycle.assessCancellation")(function* (
      changeId: ChangeId,
    ) {
      const change = yield* changes.getChange(changeId);
      if (isTerminal(change.phase))
        return { _tag: "Blocked", reasons: [finishedReason(change)], toMerge: [] } satisfies Readiness;
      const sourceLinks = yield* links.listRepositories(changeId);
      return readinessFrom(yield* cancellationReasons(change, sourceLinks), []);
    });

    const completeChange = completeChangeWith(context);
    const cancelChange = cancelChangeWith(context);

    const reopenChange = Effect.fn("ChangeLifecycle.reopenChange")(function* (changeId: ChangeId) {
      return yield* withOperation(
        changeId,
        Effect.gen(function* () {
          const reopened = yield* changes.reopen(changeId);
          yield* record(changeId, { id: "reopen", label: `reopen as ${reopened.phase}`, state: "done" });
          return reopened;
        }),
      );
    });

    return { assessCompletion, assessCancellation, completeChange, cancelChange, reopenChange };
  }),
);
