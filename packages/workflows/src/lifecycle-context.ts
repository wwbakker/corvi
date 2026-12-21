/**
 * What every lifecycle operation shares: the services it runs over, the per-change operation
 * lock, the progress journal, and the removal/cleanup/assessment steps completion and
 * cancellation both take. Built once by the lifecycle layer (`./lifecycle.ts`).
 */
import { Effect, Ref, type Result } from "effect";

import { AgentTranscripts, TRANSCRIPTS_DIRECTORY } from "@corvi/agents/transcripts";
import { ChangeService } from "@corvi/changes/changes";
import { ChangeRepositories } from "@corvi/changes/repositories";
import type { ChangeFormatTooNew, ChangeStoreError } from "@corvi/changes/errors";
import { OperationProgress, type OperationStep } from "@corvi/changes/progress";
import { checkoutLocationOf } from "@corvi/changes/rules";
import { isCloneCheckout } from "@corvi/contracts/changes";
import type { Change, ChangeId, Repository, RepositoryRef } from "@corvi/contracts/changes";
import { AbsolutePath, trimTrailingSeparators } from "@corvi/contracts/paths";
import { CheckoutError, Repositories, type BranchCleanup } from "@corvi/repositories";

import { ChangeShelves } from "./shelves.ts";
import {
  ChangeOperationInProgress,
  Issues,
  ProviderError,
  PullRequests,
  TerminalSessions,
  branchOf,
  withoutRepeatedChangeWideHardReasons,
  worktreeLinks,
  type LifecycleReason,
  type OutstandingPullRequest,
  type RemovalOutcome,
} from "./lifecycle-model.ts";

/** Build the shared lifecycle context from the services in scope. */
export const makeLifecycleContext = Effect.gen(function* () {
  const changes = yield* ChangeService;
  const links = yield* ChangeRepositories;
  const repositories = yield* Repositories;
  const progress = yield* OperationProgress;
  const pullRequests = yield* PullRequests;
  const issues = yield* Issues;
  const terminals = yield* TerminalSessions;
  const shelves = yield* ChangeShelves;
  const transcripts = yield* AgentTranscripts;
  const active = yield* Ref.make<ReadonlySet<string>>(new Set());

  const record = (
    changeId: ChangeId,
    step: OperationStep,
  ): Effect.Effect<void, ChangeFormatTooNew | ChangeStoreError> => progress.record({ changeId, step });

  const subjectOf = (change: Change, link: Repository): RepositoryRef => ({
    changeId: change.changeId,
    repositoryId: link.repositoryId,
  });

  const removalSafety = (
    change: Change,
    link: Repository,
    options: { readonly uncommittedWorkCaptured?: boolean } = {},
  ): Effect.Effect<RemovalOutcome, CheckoutError> =>
    Effect.gen(function* () {
      const worktree = AbsolutePath.make(checkoutLocationOf(change, link));
      // A borrowed selection may name a remote ref; prove integration against the checkout's
      // actual local commits, never against a remote tip that omits unpushed work.
      const checkout =
        link.branch.kind === "existing" ? yield* repositories.inspectCheckout(worktree) : undefined;
      const branch = checkout
        ? checkout._tag === "Present"
          ? checkout.branch
          : undefined
        : branchOf(change, link);
      return yield* repositories.assessRemoval({
        worktree,
        branch,
        ...(options.uncommittedWorkCaptured ? { uncommittedWorkCaptured: true } : {}),
      });
    }).pipe(
      Effect.result,
      Effect.flatMap((assessed): Effect.Effect<RemovalOutcome, CheckoutError> => {
        if (assessed._tag === "Success") return Effect.succeed(assessed.success);
        const failure = assessed.failure;
        if (failure._tag === "NotARepository") return Effect.succeed({ _tag: "Gone" } as const);
        return Effect.fail(failure);
      }),
    );

  /** Take a change's checkout away: a worktree is removed from its repository; a clone first puts
   * its branches into the repository it came from, so the commits survive either way. */
  const removeCheckout = (change: Change, link: Repository): Effect.Effect<void, CheckoutError> => {
    const worktree = AbsolutePath.make(checkoutLocationOf(change, link));
    const removal = isCloneCheckout(link)
      ? Effect.asVoid(repositories.removeClone({ clone: worktree }))
      : repositories.removeWorktree({ worktree, force: true });
    return removal.pipe(
      Effect.mapError((error) =>
        error._tag === "NotARepository"
          ? new CheckoutError({
              operation: "remove-worktree",
              directory: worktree,
              message: "the checkout is no longer a repository",
            })
          : error,
      ),
    );
  };

  const cleanupBranch = (change: Change, link: Repository): Effect.Effect<BranchCleanup, CheckoutError> =>
    repositories
      .removeBranchIfIntegrated({
        repository: AbsolutePath.make(link.originalLocation),
        branch: change.branch,
      })
      .pipe(Effect.catchTag("NotARepository", () => Effect.succeed("absent" as const)));

  /** Copy the agent sessions that ran in the change into it before it moves, so the archive
   * keeps them. Never fatal: a change is archived whether or not its transcripts could be read,
   * and the journal says which. */
  const keepTranscripts = (change: Change): Effect.Effect<void, ChangeFormatTooNew | ChangeStoreError> =>
    Effect.gen(function* () {
      const step = { id: "transcripts", label: "keep the agent transcripts" };
      yield* record(change.changeId, { ...step, state: "running" });
      const from = trimTrailingSeparators(change.workspaceLocation);
      const collected = yield* transcripts
        .collect({
          from: AbsolutePath.make(from),
          to: AbsolutePath.make(`${from}/${TRANSCRIPTS_DIRECTORY}`),
        })
        .pipe(Effect.result);
      if (collected._tag === "Failure") {
        yield* record(change.changeId, { ...step, state: "failed", detail: collected.failure.message });
        return;
      }
      const { copied, notes } = collected.success;
      const detail = [`${copied} session${copied === 1 ? "" : "s"}`, ...notes].join("; ");
      yield* record(change.changeId, { ...step, state: "done", detail });
    });

  const completionAssessment = (
    change: Change,
    sourceLinks: readonly Repository[],
    fresh: boolean,
  ): Effect.Effect<
    {
      readonly reasons: readonly LifecycleReason[];
      readonly toMerge: readonly { link: Repository; number: number }[];
    },
    ProviderError | CheckoutError
  > =>
    Effect.gen(function* () {
      const reasons: LifecycleReason[] = [];
      const toMerge: { link: Repository; number: number }[] = [];
      for (const link of sourceLinks) {
        const subject = subjectOf(change, link);
        const state = yield* pullRequests.readiness({ change, repository: subject, fresh });
        if (state.merged) {
          // Already in the base; nothing to do.
        } else if (state.ready) {
          toMerge.push({ link, number: state.number });
        } else if (state.kind === "hard") {
          // A fact no repository owns — the token at its limit, which shuts every repository at
          // once — so no subject: it is the change's, and said once for all of them. Nothing
          // acknowledges a hard reason, so it never needs one to be matched against.
          reasons.push({
            code: "review-pending",
            kind: "hard",
            text: state.reason ?? `pull request #${state.number} is not ready`,
            facts: `review:${state.reason ?? ""}`,
          });
        } else {
          reasons.push({
            code: "review-pending",
            subject,
            kind: "forceable",
            text: state.reason ?? `pull request #${state.number} is not ready`,
            facts: `review:${link.repositoryId}:${state.number}:${state.reason ?? ""}`,
          });
        }
        if (link.location !== "new") continue;
        const safety = yield* removalSafety(change, link);
        if (safety._tag === "Gone" || safety._tag === "Safe") continue;
        for (const reason of safety.reasons)
          reasons.push({ ...reason, subject, kind: reason.kind, text: reason.text });
      }
      return { reasons: withoutRepeatedChangeWideHardReasons(reasons), toMerge };
    });

  const cancellationReasons = (
    change: Change,
    sourceLinks: readonly Repository[],
  ): Effect.Effect<readonly LifecycleReason[], CheckoutError> =>
    Effect.gen(function* () {
      const reasons: LifecycleReason[] = [];
      for (const link of worktreeLinks(sourceLinks)) {
        const subject = subjectOf(change, link);
        // The uncommitted files are shelved before the worktree goes, so only the commits are a
        // question here.
        const safety = yield* removalSafety(change, link, { uncommittedWorkCaptured: true });
        if (safety._tag === "Gone" || safety._tag === "Safe") continue;
        for (const reason of safety.reasons)
          reasons.push({ ...reason, subject, kind: reason.kind, text: reason.text });
      }
      return reasons;
    });

  const withOperation = <A, E, R>(
    changeId: ChangeId,
    work: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | ChangeOperationInProgress, R> =>
    Effect.acquireUseRelease(
      Ref.modify(active, (set): [boolean, ReadonlySet<string>] =>
        set.has(changeId) ? [false, set] : [true, new Set(set).add(changeId)],
      ).pipe(
        Effect.flatMap((acquired) =>
          acquired
            ? Effect.void
            : Effect.fail(
                new ChangeOperationInProgress({
                  changeId,
                  message: `change ${changeId} already has an operation in progress`,
                }),
              ),
        ),
      ),
      () => work,
      () =>
        Ref.update(active, (set) => {
          const next = new Set(set);
          next.delete(changeId);
          return next;
        }),
    );

  const mergeList = (
    change: Change,
    toMerge: readonly { readonly link: Repository; readonly number: number }[],
  ): readonly OutstandingPullRequest[] =>
    toMerge.map(({ link, number }) => ({ repository: subjectOf(change, link), number }));

  const detailOf = (error: unknown): string =>
    typeof error === "object" && error !== null && "message" in error
      ? String((error as { message: unknown }).message)
      : String(error);

  /** Record a step before and after; a failure is journaled before it propagates. */
  const runStep = <A, E, R>(
    changeId: ChangeId,
    id: string,
    label: string,
    work: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | ChangeFormatTooNew | ChangeStoreError, R> =>
    Effect.gen(function* () {
      yield* record(changeId, { id, label, state: "running" });
      const attempt: Result.Result<A, E> = yield* work.pipe(Effect.result);
      if (attempt._tag === "Failure") {
        yield* record(changeId, { id, label, state: "failed", detail: detailOf(attempt.failure) });
        return yield* Effect.fail(attempt.failure);
      }
      yield* record(changeId, { id, label, state: "done" });
      return attempt.success;
    });

  return {
    changes,
    links,
    repositories,
    progress,
    pullRequests,
    issues,
    terminals,
    shelves,
    transcripts,
    active,
    record,
    subjectOf,
    removalSafety,
    removeCheckout,
    cleanupBranch,
    keepTranscripts,
    completionAssessment,
    cancellationReasons,
    withOperation,
    mergeList,
    detailOf,
    runStep,
  };
});

/** The shared lifecycle context. */
export type LifecycleContext = Effect.Success<typeof makeLifecycleContext>;
