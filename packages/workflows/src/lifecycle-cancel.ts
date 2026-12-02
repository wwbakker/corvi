/** Cancelling a change: shelve uncommitted work, remove its checkouts, and archive it, leaving what others can see. */
import { Effect } from "effect";

import { checkoutLocationOf, isTerminal } from "@corvi/changes/rules";
import type { ChangeId } from "@corvi/contracts/changes";
import { AbsolutePath } from "@corvi/contracts/paths";
import { CheckoutError } from "@corvi/repositories";

import {
  acknowledgementOutcome,
  createdBranch,
  finishedReason,
  worktreeLinks,
  type Acknowledgement,
  type LifecycleOutcome,
} from "./lifecycle-model.ts";

import type { LifecycleContext } from "./lifecycle-context.ts";
import type { Interface } from "./lifecycle-model.ts";

export const cancelChangeWith = (context: LifecycleContext): Interface["cancelChange"] => {
  const {
    changes,
    links,
    pullRequests,
    issues,
    terminals,
    shelves,
    record,
    subjectOf,
    removalSafety,
    removeCheckout,
    cleanupBranch,
    keepTranscripts,
    cancellationReasons,
    withOperation,
  } = context;
  return Effect.fn("ChangeLifecycle.cancelChange")(function* (input: {
    readonly changeId: ChangeId;
    readonly acknowledgements?: readonly Acknowledgement[];
  }) {
    return yield* withOperation(
      input.changeId,
      Effect.gen(function* () {
        const change = yield* changes.getChange(input.changeId);
        if (isTerminal(change.phase))
          return {
            _tag: "Blocked",
            operation: "cancel",
            reasons: [finishedReason(change)],
            toMerge: [],
          } satisfies LifecycleOutcome;

        const sourceLinks = yield* links.listRepositories(input.changeId);
        const reasons = yield* cancellationReasons(change, sourceLinks);
        const acknowledgements = input.acknowledgements ?? [];
        const refusal = acknowledgementOutcome("cancel", reasons, acknowledgements);
        if (refusal) return refusal;

        const loose: string[] = [];
        // The plan first: a page opened mid-operation shows what is still coming.
        yield* record(change.changeId, { id: "loose", label: "collect the loose ends", state: "waiting" });
        for (const link of worktreeLinks(sourceLinks)) {
          yield* record(change.changeId, {
            id: `shelve:${link.directoryName}`,
            label: `shelve ${link.directoryName}`,
            state: "waiting",
          });
          yield* record(change.changeId, {
            id: `worktrees:${link.directoryName}`,
            label: `remove ${link.directoryName}`,
            state: "waiting",
          });
        }
        yield* record(change.changeId, { id: "terminal", label: "close the terminal", state: "waiting" });
        yield* record(change.changeId, {
          id: "transcripts",
          label: "keep the agent transcripts",
          state: "waiting",
        });
        yield* record(change.changeId, { id: "archive", label: "archive the change", state: "waiting" });
        yield* record(change.changeId, { id: "loose", label: "collect the loose ends", state: "running" });
        const outstanding = yield* pullRequests.outstanding(change).pipe(Effect.result);
        if (outstanding._tag === "Success") {
          for (const pullRequest of outstanding.success)
            loose.push(
              `pull request #${pullRequest.number} is still open in ${pullRequest.repository.repositoryId}`,
            );
        } else {
          loose.push("could not read the open pull requests");
        }
        const issue = yield* issues.current(change).pipe(Effect.result);
        if (issue._tag === "Success") {
          loose.push(...issue.success);
        } else {
          loose.push("could not read the issue");
        }
        yield* record(change.changeId, { id: "loose", label: "collect the loose ends", state: "done" });

        for (const link of worktreeLinks(sourceLinks)) {
          const id = `worktrees:${link.directoryName}`;
          const label = `remove ${link.directoryName}`;
          const shelveId = `shelve:${link.directoryName}`;
          const shelveLabel = `shelve ${link.directoryName}`;
          const present = yield* removalSafety(change, link, { uncommittedWorkCaptured: true });
          if (present._tag === "Gone") {
            yield* record(change.changeId, {
              id: shelveId,
              label: shelveLabel,
              state: "done",
              detail: "nothing to shelve",
            });
            yield* record(change.changeId, { id, label, state: "done", detail: "nothing to remove" });
            continue;
          }
          // The uncommitted work goes on a shelf first; the worktree is removed only once it is
          // clean, which is what makes cancelling an operation that can be undone.
          yield* record(change.changeId, { id: shelveId, label: shelveLabel, state: "running" });
          const shelved = yield* shelves
            .shelveRepository({
              changeId: change.changeId,
              repository: link.directoryName,
              reason: "cancel",
              allowLarge: true,
            })
            .pipe(
              Effect.catchTag("NotARepository", (error) =>
                Effect.fail(
                  new CheckoutError({
                    operation: "capture",
                    directory: error.directory,
                    message: "the checkout is no longer a repository",
                  }),
                ),
              ),
            );
          if (shelved._tag === "Shelved") {
            const count = shelved.shelf.files.length;
            yield* record(change.changeId, {
              id: shelveId,
              label: shelveLabel,
              state: "done",
              detail: `${count} file${count === 1 ? "" : "s"} shelved`,
            });
            loose.push(
              `the uncommitted work in ${link.directoryName} is shelved; reopening the change applies it`,
            );
          } else if (shelved._tag === "Clean") {
            yield* record(change.changeId, {
              id: shelveId,
              label: shelveLabel,
              state: "done",
              detail: "nothing uncommitted",
            });
          } else {
            const text =
              shelved._tag === "Conflicted"
                ? `conflicts in ${shelved.files.join(", ")}: resolve them before cancelling`
                : shelved._tag === "Changed"
                  ? `${shelved.reason}: try again`
                  : "the uncommitted work could not be shelved";
            yield* record(change.changeId, {
              id: shelveId,
              label: shelveLabel,
              state: "failed",
              detail: text,
            });
            return {
              _tag: "Blocked",
              operation: "cancel",
              reasons: [
                {
                  code: "dirty-worktree",
                  subject: subjectOf(change, link),
                  kind: "hard",
                  text,
                  facts: `shelve:${shelved._tag}`,
                },
              ],
              toMerge: [],
            } satisfies LifecycleOutcome;
          }
          yield* record(change.changeId, { id, label, state: "running" });
          const safety = yield* removalSafety(change, link);
          if (safety._tag === "Gone") {
            yield* record(change.changeId, { id, label, state: "done", detail: "nothing to remove" });
            continue;
          }
          if (safety._tag !== "Safe") {
            const fresh = safety.reasons.map((reason) => ({
              ...reason,
              subject: subjectOf(change, link),
              kind: reason.kind,
              text: reason.text,
            }));
            const refusal = acknowledgementOutcome("cancel", fresh, acknowledgements);
            if (refusal) return refusal;
          }
          yield* removeCheckout(AbsolutePath.make(checkoutLocationOf(change, link)));
          // Only a branch Corvi created for this worktree is deleted; a borrowed one stays.
          const cleanup = createdBranch(link) ? yield* cleanupBranch(change, link) : ("absent" as const);
          // The branch survives when its content is not in the base; say so.
          if (cleanup === "kept") loose.push(`the branch ${change.branch} is kept in ${link.directoryName}`);
          yield* record(change.changeId, { id, label, state: "done" });
        }

        yield* record(change.changeId, { id: "terminal", label: "close the terminal", state: "running" });
        yield* terminals.stop(change.changeId);
        yield* record(change.changeId, { id: "terminal", label: "close the terminal", state: "done" });

        yield* keepTranscripts(change);

        yield* record(change.changeId, { id: "archive", label: "archive the change", state: "running" });
        const cancelled = yield* changes.transitionTo(change.changeId, "Cancelled");
        yield* record(change.changeId, { id: "archive", label: "archive the change", state: "done" });

        return { _tag: "Done", change: cancelled, notes: [], loose } satisfies LifecycleOutcome;
      }),
    );
  });
};
