/** Completion, cancellation and reopening over the capabilities.
 *
 * These are the only writers of terminal phases, and reopening is the only way out of one. An earlier assessment is never authorization:
 * every destructive step rechecks the facts it acts on, and a changed fact needs a fresh
 * acknowledgement. The journal is written step by step, so a half-finished operation stays
 * legible from a page that was never open.
 */
import { Context, type Effect, Schema } from "effect";

import type {
  ChangeConflict,
  ChangeFormatTooNew,
  ChangeNotFound,
  ChangeStoreError,
  InvalidTransition,
  RepositoryNotFound,
  RepositoryStoreError,
} from "@corvi/changes/errors";
import type { OperationStep } from "@corvi/changes/progress";
import { effectiveBranchOf } from "@corvi/changes/record";
import { ChangeId } from "@corvi/contracts/changes";
import type { Change, Repository, RepositoryRef } from "@corvi/contracts/changes";
import type { RemovalAssessment } from "@corvi/repositories";
import type { CheckoutError } from "@corvi/repositories";

export class ChangeOperationInProgress extends Schema.TaggedError<ChangeOperationInProgress>()(
  "ChangeOperationInProgress",
  {
    changeId: ChangeId,
    /** The sentence the user sees: an error without one reaches a transport boundary as an empty
     * string, which is rendered as the error's type name instead. */
    message: Schema.String,
  },
) {}

export class ProviderError extends Schema.TaggedError<ProviderError>()("ProviderError", {
  provider: Schema.String,
  operation: Schema.String,
  message: Schema.String,
  // The cause is an opaque in-process throwable that is never serialized; `Schema.Unknown`
  // preserves it exactly (on decode `Schema.Defect()` is lossy).
  cause: Schema.optional(Schema.Unknown),
}) {}

export class TerminalError extends Schema.TaggedError<TerminalError>()("TerminalError", {
  changeId: ChangeId,
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

export type AcknowledgementCode =
  "review-pending" | "unpushed" | "untracked" | "ownership-unverified" | "shared-worktree" | "provider-veto";

export type LifecycleReasonCode = AcknowledgementCode | "dirty-worktree" | "finished";

export type LifecycleReason = {
  readonly code: LifecycleReasonCode;
  readonly subject?: RepositoryRef;
  readonly kind: "forceable" | "hard";
  readonly text: string;
  /** Fingerprints the observed facts: changed facts need a fresh acknowledgement. */
  readonly facts: string;
};

export type Readiness =
  | { readonly _tag: "Ready"; readonly toMerge: readonly OutstandingPullRequest[] }
  | {
      readonly _tag: "AcknowledgementRequired";
      readonly reasons: readonly LifecycleReason[];
      readonly toMerge: readonly OutstandingPullRequest[];
    }
  | {
      readonly _tag: "Blocked";
      readonly reasons: readonly LifecycleReason[];
      readonly toMerge: readonly OutstandingPullRequest[];
    };

export type Acknowledgement = {
  readonly code: AcknowledgementCode;
  readonly subject?: RepositoryRef;
  readonly facts: string;
};

export type LifecycleOutcome =
  | {
      readonly _tag: "Done";
      readonly change: Change;
      readonly notes: readonly string[];
      readonly loose: readonly string[];
    }
  | {
      readonly _tag: "NeedsAcknowledgement";
      readonly operation: "complete" | "cancel";
      readonly reasons: readonly LifecycleReason[];
      readonly toMerge: readonly OutstandingPullRequest[];
    }
  | {
      readonly _tag: "Blocked";
      readonly operation: "complete" | "cancel";
      readonly reasons: readonly LifecycleReason[];
      readonly toMerge: readonly OutstandingPullRequest[];
    };

export type PullRequestState = {
  readonly repository: RepositoryRef;
  readonly number: number;
  readonly ready: boolean;
  readonly merged: boolean;
  readonly reason?: string;
  /** Why the pull request is not ready, where the provider can say: `hard` needs no
   * acknowledgement because none would change it, so it blocks rather than asks. Absent reads as
   * `forceable`, the shape every provider had before this existed. */
  readonly kind?: "forceable" | "hard";
};

export type OutstandingPullRequest = {
  readonly repository: RepositoryRef;
  readonly number: number;
};

export interface PullRequestsInterface {
  readonly readiness: (input: {
    readonly change: Change;
    readonly repository: RepositoryRef;
    /** The click path forgets cached reads and fetches before deciding; the poll does not. */
    readonly fresh: boolean;
  }) => Effect.Effect<PullRequestState, ProviderError>;
  readonly merge: (input: {
    readonly change: Change;
    readonly repository: RepositoryRef;
    readonly number: number;
  }) => Effect.Effect<string | undefined, ProviderError>;
  readonly outstanding: (change: Change) => Effect.Effect<readonly OutstandingPullRequest[], ProviderError>;
}

export class PullRequests extends Context.Service<PullRequests, PullRequestsInterface>()(
  "corvi/workflows/PullRequests",
) {}

export interface IssuesInterface {
  /** The completion steps this change's integrations plan, in order; empty when none apply. The
   * workflow journals them as `waiting` before anything runs. */
  readonly plan: (change: Change) => Effect.Effect<readonly OperationStep[], ProviderError>;
  /** Run one planned step; a note may explain what it did. */
  readonly run: (input: {
    readonly change: Change;
    readonly stepId: string;
  }) => Effect.Effect<string | undefined, ProviderError>;
  /** Where the issue stands, for a cancellation's loose ends: one line each. */
  readonly current: (change: Change) => Effect.Effect<readonly string[], ProviderError>;
}

export class Issues extends Context.Service<Issues, IssuesInterface>()("corvi/workflows/Issues") {}

export interface TerminalSessionsInterface {
  /** Stops the session this change owns; never one chosen by name, port, or resemblance. */
  readonly stop: (changeId: ChangeId) => Effect.Effect<void, TerminalError>;
}

export class TerminalSessions extends Context.Service<TerminalSessions, TerminalSessionsInterface>()(
  "corvi/workflows/TerminalSessions",
) {}

export interface Interface {
  readonly assessCompletion: (
    changeId: ChangeId,
    options?: { readonly fresh?: boolean },
  ) => Effect.Effect<
    Readiness,
    ChangeNotFound | ChangeStoreError | RepositoryStoreError | ProviderError | CheckoutError
  >;
  readonly completeChange: (input: {
    readonly changeId: ChangeId;
    readonly acknowledgements?: readonly Acknowledgement[];
    /** A fresh assessment for this operation. When absent the workflow takes one itself; when
     * present the app's click-path check is the one that ran, so no second check repeats it. */
    readonly assessment?: Readiness;
  }) => Effect.Effect<
    LifecycleOutcome,
    | ChangeNotFound
    | InvalidTransition
    | ChangeConflict
    | ChangeOperationInProgress
    | ChangeFormatTooNew
    | ChangeStoreError
    | RepositoryStoreError
    | ProviderError
    | TerminalError
    | CheckoutError
  >;
  readonly assessCancellation: (
    changeId: ChangeId,
  ) => Effect.Effect<Readiness, ChangeNotFound | ChangeStoreError | RepositoryStoreError | CheckoutError>;
  /** Cancelling shelves each worktree's uncommitted work (staged, unstaged and untracked) before
   * the worktree goes, so the files are not lost: reopening applies the shelf again. */
  readonly cancelChange: (input: {
    readonly changeId: ChangeId;
    readonly acknowledgements?: readonly Acknowledgement[];
  }) => Effect.Effect<
    LifecycleOutcome,
    | ChangeNotFound
    | InvalidTransition
    | ChangeConflict
    | ChangeOperationInProgress
    | ChangeFormatTooNew
    | ChangeStoreError
    | RepositoryStoreError
    | RepositoryNotFound
    | ProviderError
    | TerminalError
    | CheckoutError
  >;
  /** Bring a cancelled change back from the archive in the phase it was cancelled from. Its
   * checkouts and shelves are the caller's next steps: the directory is back, nothing else yet. */
  readonly reopenChange: (
    changeId: ChangeId,
  ) => Effect.Effect<
    Change,
    | ChangeNotFound
    | InvalidTransition
    | ChangeConflict
    | ChangeOperationInProgress
    | ChangeFormatTooNew
    | ChangeStoreError
  >;
}

export class ChangeLifecycle extends Context.Service<ChangeLifecycle, Interface>()(
  "corvi/workflows/ChangeLifecycle",
) {}

export const finishedReason = (change: Change): LifecycleReason => ({
  code: "finished",
  kind: "hard",
  text: `already ${change.phase.toLowerCase()}`,
  facts: `finished:${change.phase}`,
});

export const readinessFrom = (
  reasons: readonly LifecycleReason[],
  toMerge: readonly OutstandingPullRequest[],
): Readiness =>
  reasons.some((reason) => reason.kind === "hard")
    ? { _tag: "Blocked", reasons, toMerge }
    : reasons.length > 0
      ? { _tag: "AcknowledgementRequired", reasons, toMerge }
      : { _tag: "Ready", toMerge };

/** One change-wide hard fact is one line: ten repositories behind one exhausted token must not
 * read as ten problems. A hard reason a repository owns — a dirty worktree, said with its name —
 * is that repository's and always stays. Keyed by code rather than by sentence: the limit's
 * sentence carries a countdown, and two repositories refused a minute apart would otherwise be
 * two facts. */
export const withoutRepeatedChangeWideHardReasons = (
  reasons: readonly LifecycleReason[],
): readonly LifecycleReason[] => {
  const seen = new Set<string>();
  return reasons.filter((reason) => {
    if (reason.kind !== "hard" || reason.subject !== undefined) return true;
    if (seen.has(reason.code)) return false;
    seen.add(reason.code);
    return true;
  });
};

export const isAcknowledged = (
  reason: LifecycleReason,
  acknowledgements: readonly Acknowledgement[],
): boolean =>
  acknowledgements.some(
    (acknowledgement) =>
      acknowledgement.code === reason.code &&
      acknowledgement.facts === reason.facts &&
      (reason.subject
        ? acknowledgement.subject?.repositoryId === reason.subject.repositoryId
        : acknowledgement.subject === undefined),
  );

/** The refusal both operations share: a hard reason blocks, an unacknowledged one asks, and
 * nothing left means the operation may run. */
export const acknowledgementOutcome = (
  operation: "complete" | "cancel",
  reasons: readonly LifecycleReason[],
  acknowledgements: readonly Acknowledgement[],
  toMerge: readonly OutstandingPullRequest[] = [],
): LifecycleOutcome | undefined => {
  if (reasons.some((reason) => reason.kind === "hard")) {
    return { _tag: "Blocked", operation, reasons, toMerge };
  }
  if (reasons.some((reason) => !isAcknowledged(reason, acknowledgements))) {
    return { _tag: "NeedsAcknowledgement", operation, reasons, toMerge };
  }
  return undefined;
};

/** The checkouts a teardown destroys: every worktree, whatever branch it holds. */
export const worktreeLinks = (links: readonly Repository[]): readonly Repository[] =>
  links.filter((link) => link.location === "new");

/** Only a branch Corvi created for a worktree is ever deleted; a borrowed branch — an existing
 * one by name, or whatever the checkout had checked out — stays. */
export const createdBranch = (link: Repository): boolean => link.branch.kind === "change";

/** The branch a link's facts follow: the change's own, or the existing branch it named. A
 * `current` link's branch is observed at read time and never torn down, so this is only asked
 * about worktrees. */
export const branchOf = (change: Change, link: Repository): string => {
  const effective = effectiveBranchOf(change.branch, link.branch);
  return effective._tag === "Recorded" ? effective.name : change.branch;
};

export type RemovalOutcome = RemovalAssessment | { readonly _tag: "Gone" };
