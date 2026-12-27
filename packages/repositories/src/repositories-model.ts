/** Checkout work on concrete locations, over the Git adapter.
 *
 * This capability does not know about changes or links: it receives a source, a destination,
 * and a branch. The checkout-method enum and its mapping belong to the caller.
 */
import { Context, Effect, Schema } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import * as Git from "./git.ts";
import type { ChangedPath, IncomingCommit, StatusEntry, UnrecoverablePath } from "./git.ts";

export type CheckoutInspection =
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Present"; readonly branch?: string; readonly head?: string };

/** Branch-resolution, incoming-commit and changed-path facts owned by the Git adapter. */
export type {
  IncomingCommit,
  ExistingBranch,
  ChangedPath,
  PathChange,
  StatusEntry,
  UnrecoverablePath,
  UnrecoverableReason,
  WorktreeInfo,
} from "./git.ts";
export {
  parseWorktrees,
  parseWorktreeList,
  parseStatus,
  type ParsedWorktree,
  type WorktreeRecord,
  type ParsedStatus,
} from "./porcelain.ts";

/** A checkout's uncommitted work, path by path in git's own vocabulary, and how it stands
 * against its upstream: `ahead` is absent when there is none, which is not "0 ahead". */
export type LocalChanges = {
  readonly files: readonly StatusEntry[];
  readonly upstream: boolean;
  readonly ahead?: number;
};

/** What capturing a checkout's uncommitted work found. `Captured` wrote the patch: every
 * difference from `base` (HEAD), untracked files included, ignored files never. `Conflicted` is a
 * checkout in the middle of a merge: nothing is written until the conflicts are resolved. */
export type CapturedWork =
  | { readonly _tag: "Clean" }
  | { readonly _tag: "Conflicted"; readonly files: readonly string[] }
  | {
      readonly _tag: "Captured";
      readonly base: string;
      /** The branch the checkout was on; absent for a detached HEAD. */
      readonly branch?: string;
      readonly files: readonly ChangedPath[];
      readonly patchBytes: number;
    };

/** What discarding captured work did. `Changed` means the checkout no longer holds exactly what
 * was captured — a file was edited or added since — and nothing was discarded. */
export type DiscardOutcome =
  { readonly _tag: "Discarded" } | { readonly _tag: "Changed"; readonly reason: string };

/** What applying captured work did. `NotClean` and `Rejected` changed nothing; `Conflicts` left
 * conflict markers in the named files for the user to resolve. */
export type ApplyOutcome =
  | { readonly _tag: "Applied" }
  | { readonly _tag: "Conflicts"; readonly files: readonly string[] }
  | { readonly _tag: "NotClean"; readonly files: readonly string[] }
  | { readonly _tag: "Rejected"; readonly reason: string };

/** What the checkout and its upstream say about each other: how far they have drifted, where the
 * upstream's tip is, and where the remote lives — the facts an update decides on. */
export type UpstreamFacts = {
  readonly ahead: number;
  readonly behind: number;
  /** The upstream tip's sha; absent when the branch has no upstream (or its ref is gone). */
  readonly tip?: string;
  /** The remote's fetch URL, for building links back to it. */
  readonly remoteUrl?: string;
};

export class NotARepository extends Schema.TaggedError<NotARepository>()("NotARepository", {
  directory: Schema.String,
}) {}

/** One thing a removal would destroy, and the facts it was observed from. */
export type RemovalReason = {
  readonly code: "dirty-worktree" | "untracked" | "unpushed";
  readonly kind: "hard" | "forceable";
  readonly text: string;
  readonly facts: string;
};

export type RemovalAssessment =
  | { readonly _tag: "Safe" }
  | { readonly _tag: "NeedsAcknowledgement"; readonly reasons: readonly RemovalReason[] }
  | { readonly _tag: "Unsafe"; readonly reasons: readonly RemovalReason[] };

/** What happened to the branch after a checkout was removed. */
export type BranchCleanup = "deleted" | "kept" | "absent";

/** What provisioning an in-place checkout did, including the dirty case it leaves alone. */
export type InPlaceOutcome = "already" | "switched" | "created" | "skipped-dirty";

/** What a fast-forward-only refresh did: moved forward, already current, or left exactly as it
 * was, with git's own reason. */
export type ForwardOutcome =
  | { readonly _tag: "Advanced"; readonly to: string }
  | { readonly _tag: "Current" }
  | { readonly _tag: "LeftAlone"; readonly reason: string };

export class CheckoutError extends Schema.TaggedError<CheckoutError>()("CheckoutError", {
  operation: Schema.Literals([
    "inspect",
    "switch",
    "add-worktree",
    "remove-worktree",
    "fetch",
    "merge",
    "pull",
    "capture",
    "discard",
    "apply",
    "diff",
    "commit",
    "push",
    "move",
    "initialize",
  ]),
  directory: Schema.String,
  message: Schema.String,
  /** git's exit code, when the failure was git saying no; absent otherwise. */
  exitCode: Schema.optional(Schema.Number),
  // The cause is an opaque in-process throwable that is never serialized; `Schema.Unknown`
  // preserves it exactly (on decode `Schema.Defect()` is lossy).
  cause: Schema.optional(Schema.Unknown),
}) {}

/** What committing everything did: a commit, nothing to commit, or nothing done and why. */
export type CommitEverythingOutcome =
  | { readonly _tag: "Committed"; readonly hash?: string }
  | { readonly _tag: "Clean" }
  /** git is in the middle of something of its own (`what`: "a merge"): that is somebody's to finish. */
  | { readonly _tag: "InProgress"; readonly what: string }
  /** New files over the size given: nothing was committed, since history keeps a file for good. */
  | { readonly _tag: "TooLarge"; readonly files: readonly ChangedPath[] };

export interface Interface {
  /** Make `directory` a repository of its own, unless it is one: a directory inside another
   * repository gets its own all the same. */
  readonly initializeRepository: (
    directory: AbsolutePath,
  ) => Effect.Effect<"created" | "existing", CheckoutError>;
  /** Every path that differs from the last commit, every untracked file on its own, never an ignored
   * one. */
  readonly uncommittedPaths: (
    directory: AbsolutePath,
  ) => Effect.Effect<readonly ChangedPath[], NotARepository | CheckoutError>;
  /** The commit the checkout is at; absent before the first one. */
  readonly latestCommit: (
    directory: AbsolutePath,
  ) => Effect.Effect<Git.LatestCommit | undefined, NotARepository | CheckoutError>;
  /** Commit everything that is not ignored, as `author`, with nobody there: unsigned and without
   * hooks. `directory` must be the top of its repository, else `NotARepository`: a commit here
   * never takes in files of a repository around it. */
  readonly commitEverything: (input: {
    readonly directory: AbsolutePath;
    readonly message: string;
    readonly author: Git.CommitAuthor;
    readonly maxNewFileBytes: number;
  }) => Effect.Effect<CommitEverythingOutcome, NotARepository | CheckoutError>;
  readonly inspectCheckout: (directory: AbsolutePath) => Effect.Effect<CheckoutInspection, CheckoutError>;
  /** Every worktree attached to the repository, main checkout first. */
  readonly listWorktrees: (
    directory: AbsolutePath,
  ) => Effect.Effect<readonly Git.WorktreeInfo[], NotARepository | CheckoutError>;
  /** Fetches the remote, so the upstream facts read after it are current. */
  readonly fetchRemote: (
    directory: AbsolutePath,
    remote?: string,
  ) => Effect.Effect<void, NotARepository | CheckoutError>;
  /** Resolve a local/remote selection to the local attachment name and its freshness ref.
   * Reads only; missing/ambiguous refs and conflicting upstreams fail without mutation. */
  readonly resolveExistingBranch: (
    directory: AbsolutePath,
    name: string,
  ) => Effect.Effect<Git.ExistingBranch, NotARepository | CheckoutError>;
  /** What the checkout and its upstream say about each other (see `UpstreamFacts`). Reads local
   * state only; `fetchRemote` first when the answer must be current. */
  readonly inspectUpstream: (
    directory: AbsolutePath,
  ) => Effect.Effect<UpstreamFacts, NotARepository | CheckoutError>;
  /** The commits the upstream has and the checkout does not, newest first. */
  readonly incomingCommits: (
    directory: AbsolutePath,
  ) => Effect.Effect<readonly IncomingCommit[], NotARepository | CheckoutError>;
  /** The remote's default branch (its symbolic HEAD, e.g. `main`), from local metadata only;
   * never fetches. Absent when the remote has no symbolic HEAD. */
  readonly defaultRemoteBranch: (
    directory: AbsolutePath,
  ) => Effect.Effect<string | undefined, NotARepository | CheckoutError>;
  /** Whether the repository has the named remote (or any remote). */
  readonly hasRemote: (
    directory: AbsolutePath,
    remote?: string,
  ) => Effect.Effect<boolean, NotARepository | CheckoutError>;
  /** Whether a ref resolves to a commit in the repository — the remote counterpart of a named
   * existing branch, for instance. An unresolvable ref is false, never a failure. */
  readonly refExists: (
    directory: AbsolutePath,
    ref: string,
  ) => Effect.Effect<boolean, NotARepository | CheckoutError>;
  /** The base a new branch starts from, and a refresh fast-forwards toward: `origin/<default>`
   * when a remote has one, else a local `main`/`master`; absent when neither exists. */
  readonly defaultBranch: (
    directory: AbsolutePath,
  ) => Effect.Effect<string | undefined, NotARepository | CheckoutError>;
  /** Whether the working tree holds staged, modified, untracked, or conflicted entries. */
  readonly workingTreeDirty: (
    directory: AbsolutePath,
  ) => Effect.Effect<boolean, NotARepository | CheckoutError>;
  /** Moves the checkout to its upstream's tip exactly when that is a fast-forward. A dirty tree,
   * commits that were never pushed, or diverged histories fail rather than merging or rebasing. */
  readonly pullFastForward: (directory: AbsolutePath) => Effect.Effect<void, NotARepository | CheckoutError>;
  /** Moves the checkout to `to` exactly when that is a fast-forward (`git merge --ff-only`).
   * Everything else — own commits, diverged histories, uncommitted work a merge would clobber,
   * a `to` that is not something to merge — is `LeftAlone` with git's own reason, and the
   * checkout is left exactly as it was. A fast-forward that was possible and still failed (an
   * index lock, an I/O problem) is an error, not a refusal: ancestry decides, not the exit code
   * alone. Never a reset, never a rebase. */
  readonly fastForwardBranch: (input: {
    readonly directory: AbsolutePath;
    /** What to fast-forward to: the branch's freshness source, chosen by the caller. */
    readonly to: string;
  }) => Effect.Effect<ForwardOutcome, NotARepository | CheckoutError>;
  readonly removeWorktree: (input: {
    readonly worktree: AbsolutePath;
    readonly force: boolean;
  }) => Effect.Effect<void, NotARepository | CheckoutError>;
  /** Whether removing this checkout would destroy anything: uncommitted changes to tracked files
   * refuse outright; untracked files, and commits the base cannot prove it has, are acknowledged
   * first. */
  readonly assessRemoval: (input: {
    readonly worktree: AbsolutePath;
    /** The branch the change put there; absent for a detached checkout. */
    readonly branch?: string;
    /** The caller captures the uncommitted work (`captureWork`) before removing: only the commits
     * are assessed, since the files are not what the removal destroys. */
    readonly uncommittedWorkCaptured?: boolean;
  }) => Effect.Effect<RemovalAssessment, NotARepository | CheckoutError>;
  /** After a checkout is gone: delete the branch when the base proves its content landed,
   * report it kept when it remains, or absent when it never existed. A branch that refuses
   * deletion is reported kept, not failed: the removal already happened. */
  readonly removeBranchIfIntegrated: (input: {
    readonly repository: AbsolutePath;
    readonly branch: string;
  }) => Effect.Effect<BranchCleanup, NotARepository | CheckoutError>;
  /** Creates the linked worktree the change asked for. With `createMissing`, a missing branch
   * is created from `base` (the repository default when absent) — the caller fetches first when
   * that base must be current, which is what the provisioning policy does; without it an
   * existing branch is attached — local, or remote-only as a tracking branch — and a name that
   * exists nowhere is an error rather than silently created. */
  readonly provisionLinkedWorktree: (input: {
    readonly source: AbsolutePath;
    readonly directory: AbsolutePath;
    readonly branch: string;
    readonly base?: string;
    readonly createMissing: boolean;
  }) => Effect.Effect<void, NotARepository | CheckoutError>;
  /** Creates the clone the change asked for, on the branch `provisionLinkedWorktree` would attach
   * or create by the same rules, read from the source: a branch the source has locally starts
   * where it is there, a remote-only one is tracked, and a missing one is created from `base`. A
   * destination that is already a repository is left exactly as it is, and said so (`existing`):
   * its remote refs are then as old as its last fetch, not the source's. */
  readonly provisionClone: (input: {
    readonly source: AbsolutePath;
    readonly directory: AbsolutePath;
    readonly branch: string;
    readonly base?: string;
    readonly createMissing: boolean;
  }) => Effect.Effect<"created" | "existing", NotARepository | CheckoutError>;
  /** Removes a clone `provisionClone` made, after putting its branches into the source
   * repository, so every commit survives as it does when a worktree goes. Refused for anything
   * that is not such a clone, and when its source is gone: there would be nowhere to keep them. */
  readonly removeClone: (input: {
    readonly clone: AbsolutePath;
  }) => Effect.Effect<readonly Git.ReturnedBranch[], NotARepository | CheckoutError>;
  /** A ref named as the source repository has it, as the checkout at `directory` has it. A
   * worktree shares the source's refs, so it is the same name. A clone has it under that name
   * when it can resolve it (a remote's branch reads the same in both), else as the source's own
   * branch of that name under the clone's remote for the source. A ref found neither way is
   * answered unchanged, for git to refuse. Local state only: `fetchCloneSource` first when it
   * must be current. */
  readonly checkoutRef: (input: {
    readonly directory: AbsolutePath;
    readonly ref: string;
  }) => Effect.Effect<string, NotARepository | CheckoutError>;
  /** Bring a clone's copy of its source's own branches up to date. Local, so it needs no network;
   * nothing to do for a clone whose source is its `origin`, which `fetchRemote` covers. */
  readonly fetchCloneSource: (clone: AbsolutePath) => Effect.Effect<void, NotARepository | CheckoutError>;
  /** Switches the source checkout itself to the given branch. With `createMissing`, a missing
   * branch is created from `base` (the caller fetches first when that base must be current);
   * without it the branch — local, or remote-only as a tracking branch — is only switched to. A
   * dirty checkout is left exactly as it is. */
  readonly provisionInPlace: (input: {
    readonly source: AbsolutePath;
    readonly branch: string;
    readonly base?: string;
    readonly createMissing: boolean;
  }) => Effect.Effect<InPlaceOutcome, NotARepository | CheckoutError>;
  /** What is uncommitted in the checkout, staged and unstaged apart, and its upstream standing.
   * Read live: this is the file being edited. */
  readonly inspectLocalChanges: (
    directory: AbsolutePath,
  ) => Effect.Effect<LocalChanges, NotARepository | CheckoutError>;
  /** How many commits the checkout has that `from` does not — what a branch with no upstream has
   * that nobody else has; 0 when `from` does not resolve. */
  readonly countCommitsSince: (input: {
    readonly directory: AbsolutePath;
    readonly from: string;
  }) => Effect.Effect<number, NotARepository | CheckoutError>;
  /** The files of the checkout under `under` (worktree-relative, "" for the whole checkout) that
   * someone browsing it would want: tracked and untracked, never ignored ones or `.git`. */
  readonly listFiles: (input: {
    readonly directory: AbsolutePath;
    readonly under: string;
  }) => Effect.Effect<readonly string[], NotARepository | CheckoutError>;
  /** Which of `paths` (worktree-relative) git ignores: a file made there is not one `listFiles`
   * will list. */
  readonly ignoredPaths: (input: {
    readonly directory: AbsolutePath;
    readonly paths: readonly string[];
  }) => Effect.Effect<readonly string[], NotARepository | CheckoutError>;
  /** What of `under` (a file or folder, worktree-relative) would be lost for good by deleting it:
   * unstaged edits, untracked files, and ignored ones — a wholly ignored folder as one entry. What a
   * commit or the index holds is not in it. Read live, so it can be asked again before deleting. */
  readonly unrecoverablePaths: (input: {
    readonly directory: AbsolutePath;
    readonly under: string;
  }) => Effect.Effect<readonly UnrecoverablePath[], NotARepository | CheckoutError>;
  /** Rename a tracked file or folder of the checkout the way `git mv` does, the rename staged.
   * `to`'s folder exists and nothing is at `to`; nothing is forced, so git's refusal — an untracked
   * path, something in the way — is a `CheckoutError` in git's words. */
  readonly movePath: (input: {
    readonly directory: AbsolutePath;
    readonly from: string;
    readonly to: string;
  }) => Effect.Effect<void, NotARepository | CheckoutError>;
  /** One file's diff: the staged half against HEAD, or the working tree against the index; an
   * untracked file — the caller read the status and knows — against nothing. */
  readonly diffFile: (input: {
    readonly directory: AbsolutePath;
    readonly path: string;
    readonly staged: boolean;
    readonly untracked: boolean;
  }) => Effect.Effect<string, NotARepository | CheckoutError>;
  /** Commit exactly `paths` — new files and deletions included — and nothing else that happens to
   * be staged. A refusal is a `CheckoutError` carrying git's words. */
  readonly commitPaths: (input: {
    readonly directory: AbsolutePath;
    readonly message: string;
    readonly paths: readonly string[];
  }) => Effect.Effect<{ readonly hash?: string }, NotARepository | CheckoutError>;
  /** Push the branch the checkout is on (`fallbackBranch` when it is detached) to `origin`,
   * setting its upstream — the first push of a change's branch is where it comes to exist on the
   * remote. A refusal is a `CheckoutError` carrying git's words. */
  readonly pushBranch: (input: {
    readonly directory: AbsolutePath;
    readonly fallbackBranch: string;
  }) => Effect.Effect<{ readonly summary: string }, NotARepository | CheckoutError>;
  /** Write the checkout's uncommitted work — staged, unstaged and untracked — as one patch at
   * `patchFile`, against HEAD. The checkout itself is not touched: discarding is a separate,
   * rechecked step, so the caller can keep the patch safe before anything goes. A checkout with
   * no commit yet has nothing to capture against and fails. */
  readonly captureWork: (input: {
    readonly directory: AbsolutePath;
    readonly patchFile: AbsolutePath;
  }) => Effect.Effect<CapturedWork, NotARepository | CheckoutError>;
  /** Discard captured work, after rechecking that the checkout still holds exactly it: the same
   * paths as `files`, and a patch that reverse-applies. Anything else is `Changed` and nothing is
   * discarded. Tracked files go back to HEAD; only the captured untracked files are deleted, and
   * ignored files are never touched. */
  readonly discardWork: (input: {
    readonly directory: AbsolutePath;
    readonly patchFile: AbsolutePath;
    readonly files: readonly ChangedPath[];
  }) => Effect.Effect<DiscardOutcome, NotARepository | CheckoutError>;
  /** Apply captured work to a clean checkout, falling back to a three-way merge when HEAD has
   * moved since the capture. Never applies over uncommitted work. */
  readonly applyWork: (input: {
    readonly directory: AbsolutePath;
    readonly patchFile: AbsolutePath;
  }) => Effect.Effect<ApplyOutcome, NotARepository | CheckoutError>;
}

export class Repositories extends Context.Service<Repositories, Interface>()("corvi/Repositories") {}

/** A path list short enough for one line: the first few, then how many more. */
export const pathList = (paths: readonly string[]): string => {
  const shown = paths.slice(0, 3).join(", ");
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
};

export const isClean = (tree: Git.WorkingTree): boolean =>
  tree.tracked.length === 0 && tree.untracked.length === 0;

/** The one place a Git failure becomes a `CheckoutError`. `message` states the caller's own
 * sentence when it has one; otherwise git's answer is the sentence (and, for a refusal, its exit
 * code rides along). */
export const mapGitError = <A>(
  effect: Effect.Effect<A, Git.OperationError>,
  options: {
    readonly directory: AbsolutePath;
    readonly operation: CheckoutError["operation"];
    readonly message?: string;
    readonly exitCode?: boolean;
  },
): Effect.Effect<A, CheckoutError> =>
  effect.pipe(
    Effect.mapError(
      (cause) =>
        new CheckoutError({
          operation: options.operation,
          directory: options.directory,
          message: options.message ?? cause.message,
          ...(options.exitCode && cause.exitCode !== undefined ? { exitCode: cause.exitCode } : {}),
          cause,
        }),
    ),
  );
