/** Completing a change: merge what is ready, close its issue, archive it, and remove its checkouts. */
import { Effect } from "effect";

import { checkoutLocationOf, isTerminal } from "@corvi/changes/rules";
import type { ChangeId } from "@corvi/contracts/changes";
import { AbsolutePath } from "@corvi/contracts/paths";

import {
  acknowledgementOutcome,
  createdBranch,
  finishedReason,
  readinessFrom,
  worktreeLinks,
  type Acknowledgement,
  type LifecycleOutcome,
  type Readiness,
} from "./lifecycle-model.ts";

import type { LifecycleContext } from "./lifecycle-context.ts";
import type { Interface } from "./lifecycle-model.ts";

export const completeChangeWith = (context: LifecycleContext): Interface["completeChange"] => {
  const {
    changes,
    links,
    pullRequests,
    issues,
    terminals,
    record,
    subjectOf,
    removalSafety,
    removeCheckout,
    cleanupBranch,
    keepTranscripts,
    completionAssessment,
    withOperation,
    mergeList,
    detailOf,
    runStep,
  } = context;
  return Effect.fn("ChangeLifecycle.completeChange")(function* (input: {
    readonly changeId: ChangeId;
    readonly acknowledgements?: readonly Acknowledgement[];
    readonly assessment?: Readiness;
  }) {
    return yield* withOperation(
      input.changeId,
      Effect.gen(function* () {
        const change = yield* changes.getChange(input.changeId);
        if (isTerminal(change.phase))
          return {
            _tag: "Blocked",
            operation: "complete",
            reasons: [finishedReason(change)],
            toMerge: [],
          } satisfies LifecycleOutcome;

        const sourceLinks = yield* links.listRepositories(input.changeId);
        let assessed: Readiness;
        if (input.assessment) {
          assessed = input.assessment;
        } else {
          const { reasons, toMerge } = yield* completionAssessment(change, sourceLinks, true);
          assessed = readinessFrom(reasons, mergeList(change, toMerge));
        }
        const reasons = assessed._tag === "Ready" ? [] : assessed.reasons;
        const toMerge = assessed.toMerge.flatMap((pullRequest) => {
          const link = sourceLinks.find(
            (entry) => entry.repositoryId === pullRequest.repository.repositoryId,
          );
          return link ? [{ link, number: pullRequest.number }] : [];
        });
        const acknowledgements = input.acknowledgements ?? [];
        const refusal = acknowledgementOutcome(
          "complete",
          reasons,
          acknowledgements,
          mergeList(change, toMerge),
        );
        if (refusal) return refusal;

        // The plan first: a page opened mid-operation shows what is still coming.
        const issueSteps = yield* issues.plan(change);
        yield* record(change.changeId, {
          id: "check",
          label: "check every repository is ready",
          state: "done",
        });
        for (const { link, number } of toMerge)
          yield* record(change.changeId, {
            id: `merge:${link.originalLocation}`,
            label: `merge ${link.directoryName} #${number}`,
            state: "waiting",
          });
        for (const step of issueSteps)
          yield* record(change.changeId, { id: step.id, label: step.label, state: "waiting" });
        yield* record(change.changeId, {
          id: "worktrees",
          label: "remove the worktrees",
          state: "waiting",
        });
        yield* record(change.changeId, { id: "terminal", label: "close the terminal", state: "waiting" });
        yield* record(change.changeId, {
          id: "transcripts",
          label: "keep the agent transcripts",
          state: "waiting",
        });
        yield* record(change.changeId, { id: "archive", label: "archive the change", state: "waiting" });

        const notes: string[] = [];

        // Sequential on purpose: a failed merge stops the ones after it.
        for (const { link, number } of toMerge) {
          const id = `merge:${link.originalLocation}`;
          const label = `merge ${link.directoryName} #${number}`;
          const note = yield* runStep(
            change.changeId,
            id,
            label,
            pullRequests.merge({ change, repository: subjectOf(change, link), number }),
          );
          if (note) notes.push(note);
        }

        // The integrations' steps: close the ticket, comment on the issue, whatever each one
        // planned. A failure stops the completion where it stands, like any core step.
        for (const step of issueSteps) {
          const note = yield* runStep(
            change.changeId,
            step.id,
            step.label,
            issues.run({ change, stepId: step.id }),
          );
          if (note) notes.push(note);
        }

        // One journal step for the teardown, as the page has always shown it; the removal
        // rechecks each checkout before acting.
        yield* record(change.changeId, {
          id: "worktrees",
          label: "remove the worktrees",
          state: "running",
        });
        for (const link of worktreeLinks(sourceLinks)) {
          const safety = yield* removalSafety(change, link);
          if (safety._tag === "Gone") continue;
          if (safety._tag !== "Safe") {
            const fresh = safety.reasons.map((reason) => ({
              ...reason,
              subject: subjectOf(change, link),
              kind: reason.kind,
              text: reason.text,
            }));
            const refusal = acknowledgementOutcome("complete", fresh, acknowledgements);
            if (refusal) {
              yield* record(change.changeId, {
                id: "worktrees",
                label: "remove the worktrees",
                state: "failed",
                detail: "the checkout changed since the assessment",
              });
              return refusal;
            }
          }
          const removal = yield* Effect.result(
            removeCheckout(AbsolutePath.make(checkoutLocationOf(change, link))),
          );
          if (removal._tag === "Failure") {
            yield* record(change.changeId, {
              id: "worktrees",
              label: "remove the worktrees",
              state: "failed",
              detail: detailOf(removal.failure),
            });
            return yield* removal.failure;
          }
          if (createdBranch(link)) yield* cleanupBranch(change, link);
        }
        yield* record(change.changeId, { id: "worktrees", label: "remove the worktrees", state: "done" });

        yield* runStep(change.changeId, "terminal", "close the terminal", terminals.stop(change.changeId));

        yield* keepTranscripts(change);

        const completed = yield* runStep(
          change.changeId,
          "archive",
          "archive the change",
          changes.transitionTo(change.changeId, "Completed"),
        );

        return { _tag: "Done", change: completed, notes, loose: [] } satisfies LifecycleOutcome;
      }),
    );
  });
};
