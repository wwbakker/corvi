/** The Git adapter surface the repositories capability needs.
 *
 * Adapted from `opencode/packages/core/src/git.ts` (Effect 4), and narrowed to the operations
 * this slice calls. `discover` keeps an error channel so a failed read is not mistaken for
 * absence. This entrypoint exposes only the port; the real adapter is `./node`.
 */
import { Context, Schema, type Effect } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";

export class Repository extends Schema.Class<Repository>("Git.Repository")({
  worktree: AbsolutePath,
  gitDirectory: AbsolutePath,
  commonDirectory: AbsolutePath,
}) {}

/** The branch's tracking state. `Unavailable` is a configured upstream whose comparison could
 * not be read; it must not be treated as zero ahead/behind. */
export type UpstreamState =
  | { readonly _tag: "NoUpstream" }
  | { readonly _tag: "Counted"; readonly ahead: number; readonly behind: number }
  | { readonly _tag: "Unavailable" };

export class OperationError extends Schema.TaggedError<OperationError>()("Git.OperationError", {
  operation: Schema.Literals([
    "discover",
    "checkout",
    "create",
    "remove",
    "status",
    "upstream",
    "integration",
    "merge",
    "pull",
    "patch",
    "discard",
    "diff",
    "commit",
    "push",
    "move",
  ]),
  message: Schema.String,
  directory: Schema.optional(Schema.String),
  /** git's exit code, when git ran and said no; absent when it could not be run at all. */
  exitCode: Schema.optional(Schema.Number),
  // The cause is an opaque in-process throwable that is never serialized; `Schema.Unknown`
  // preserves it exactly (on decode `Schema.Defect()` is lossy).
  cause: Schema.optional(Schema.Unknown),
}) {}

/** A selected branch's attachment and freshness names, resolved from local Git metadata. */
export type ExistingBranch = {
  readonly branch: string;
  readonly remoteRef?: string;
  readonly remote?: string;
};

/** What `git status` lists, by path. `tracked` holds staged, modified, deleted, renamed, and
 * conflicted entries; `untracked` holds new files, a wholly untracked directory as one entry
 * ending in `/`. Ignored files are in neither. */
export type WorkingTree = {
  readonly tracked: readonly string[];
  readonly untracked: readonly string[];
};

/** What happened to one path in the working tree, as a shelf records it. */
export type PathChange = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

/** One path that differs from HEAD — staged, unstaged or untracked, every untracked file listed
 * on its own — with its size on disk (0 when it is gone). Ignored files are never listed. */
export type ChangedPath = {
  readonly path: string;
  readonly change: PathChange;
  readonly bytes: number;
};

/** Why git cannot bring a path of the working tree back once it is deleted: it has edits that were
 * never staged (or is in conflict), git does not know it, or git ignores it. */
export type UnrecoverableReason = "modified" | "untracked" | "ignored";

/** One path whose content is nowhere but the working tree. A folder that is wholly ignored is one
 * entry, not one per file in it. */
export type UnrecoverablePath = {
  readonly path: string;
  readonly reason: UnrecoverableReason;
};

/** One path as `git status` reports it, in git's own vocabulary: the XY pair (porcelain v2's `.`
 * is "nothing here"), which halves it is in, and where a rename came from. */
export type StatusEntry = {
  readonly path: string;
  readonly index: string;
  readonly worktree: string;
  readonly staged: boolean;
  readonly unstaged: boolean;
  readonly untracked: boolean;
  readonly from?: string;
};

/** The working tree and the branch's standing against its upstream, read in one status. */
export type BranchStatus = {
  readonly entries: readonly StatusEntry[];
  /** Whether the branch has an upstream at all. */
  readonly upstream: boolean;
  /** Commits ahead of the upstream; absent without one. */
  readonly ahead?: number;
};

/** What applying a patch did: applied cleanly (the index left as it was before), or git's own
 * refusal. A refusal that left conflict markers is read from the status afterwards. */
export type PatchApplication =
  { readonly _tag: "Applied" } | { readonly _tag: "Failed"; readonly message: string };

/** One commit an upstream has that the checkout does not, as a list reads it. */
export type IncomingCommit = {
  readonly sha: string;
  readonly subject: string;
};

/** The commit a checkout is at, as a line about it reads. */
export type LatestCommit = {
  readonly hash: string;
  readonly subject: string;
  /** When it was committed, as an ISO time. */
  readonly at: string;
};

/** Who a commit is by. */
export type CommitAuthor = {
  readonly name: string;
  readonly email: string;
};

/** The remote a clone has for the repository it was made from, when that repository has remotes
 * of its own (one with none is the clone's `origin`). */
export const CLONE_SOURCE_REMOTE = "source";

/** A clone Corvi made of a source repository, and the name it knows that repository by: `source`
 * beside the remotes copied from it, or `origin` when the source had no remote and is the clone's
 * only one. */
export type CloneInfo = {
  readonly repository: Repository;
  readonly sourceRemote: string;
};

/** A branch of a clone that was put into its source repository, and the name it has there: its
 * own, or one under `corvi-kept/` when the source's branch of that name could not take it. */
export type ReturnedBranch = {
  readonly branch: string;
  readonly as: string;
};

export type WorktreeInfo = {
  readonly path: AbsolutePath;
  readonly branch?: string;
  readonly head?: string;
  readonly main: boolean;
  readonly bare: boolean;
  readonly prunable: boolean;
};

export interface Interface {
  readonly repo: {
    readonly discover: (directory: AbsolutePath) => Effect.Effect<Repository | undefined, OperationError>;
    /** The repository `directory` is the top of; absent for a directory further down in one. */
    readonly discoverTop: (directory: AbsolutePath) => Effect.Effect<Repository | undefined, OperationError>;
    /** Make `directory` a repository of its own, on the branch `main`, with nothing from the user's
     * template folder (its hooks among them). The files in it are left as they are, uncommitted. */
    readonly initialize: (directory: AbsolutePath) => Effect.Effect<void, OperationError>;
    /** Whether the repository has any remote (or the named one). */
    readonly hasRemote: (repository: Repository, remote?: string) => Effect.Effect<boolean, OperationError>;
    /** The remote's fetch URL, for building links back to it. Absent when the remote is not
     * configured; never a failure. */
    readonly remoteUrl: (
      repository: Repository,
      remote?: string,
    ) => Effect.Effect<string | undefined, OperationError>;
  };
  readonly history: {
    readonly branch: (repository: Repository) => Effect.Effect<string | undefined, OperationError>;
    readonly head: (repository: Repository) => Effect.Effect<string | undefined, OperationError>;
    /** The commit HEAD is at; absent before the first one. */
    readonly latestCommit: (
      repository: Repository,
    ) => Effect.Effect<LatestCommit | undefined, OperationError>;
    readonly branchExists: (repository: Repository, branch: string) => Effect.Effect<boolean, OperationError>;
    /** Resolve a local or remote branch selection without creating or switching anything. */
    readonly resolveExistingBranch: (
      repository: Repository,
      name: string,
    ) => Effect.Effect<ExistingBranch, OperationError>;
    /** Whether a ref resolves to a commit — a remote counterpart like `origin/feature`, for
     * instance. An unresolvable ref is false, not a failure. */
    readonly refExists: (repository: Repository, ref: string) => Effect.Effect<boolean, OperationError>;
    /** Whether `ancestor` is an ancestor of `descendant` (`git merge-base --is-ancestor`). An
     * unresolvable ref is false: an unknown revision proves nothing. */
    readonly isAncestor: (
      repository: Repository,
      input: { readonly ancestor: string; readonly descendant: string },
    ) => Effect.Effect<boolean, OperationError>;
    readonly upstream: (repository: Repository) => Effect.Effect<UpstreamState, OperationError>;
    /** The remote's symbolic HEAD, from local metadata only; never fetches. */
    readonly defaultRemoteBranch: (
      repository: Repository,
      remote?: string,
    ) => Effect.Effect<string | undefined, OperationError>;
    /** The upstream tip's sha, when the branch has an upstream whose ref exists. */
    readonly upstreamTip: (repository: Repository) => Effect.Effect<string | undefined, OperationError>;
    /** The commits the upstream has and HEAD does not, newest first. Empty without an upstream. */
    readonly upstreamCommits: (
      repository: Repository,
    ) => Effect.Effect<readonly IncomingCommit[], OperationError>;
    /** How many commits HEAD has that `from` does not; 0 when `from` does not resolve. */
    readonly countCommitsSince: (
      repository: Repository,
      from: string,
    ) => Effect.Effect<number, OperationError>;
    /** The base a new branch starts from: `origin/<default>` when a remote has one, else a local
     * `main` or `master`; absent when neither exists. */
    readonly defaultBranch: (repository: Repository) => Effect.Effect<string | undefined, OperationError>;
  };
  readonly status: {
    readonly workingTree: (repository: Repository) => Effect.Effect<WorkingTree, OperationError>;
    /** Every changed path with both halves of git's status, and the branch's upstream standing. */
    readonly branchStatus: (repository: Repository) => Effect.Effect<BranchStatus, OperationError>;
    /** Every path that differs from HEAD, one entry per file (untracked directories expanded). */
    readonly changedPaths: (repository: Repository) => Effect.Effect<readonly ChangedPath[], OperationError>;
    /** What git is in the middle of (a merge, a rebase, …) or holds its index's lock for, in a word;
     * absent when it is in the middle of nothing. */
    readonly inProgress: (repository: Repository) => Effect.Effect<string | undefined, OperationError>;
    /** Every file git would show someone browsing the checkout under `under` (a directory
     * relative to the worktree, "" for all of it): tracked files and untracked ones that are not
     * ignored, as worktree-relative paths, sorted. Ignored files and `.git` are never listed. */
    readonly listedFiles: (
      repository: Repository,
      under: string,
    ) => Effect.Effect<readonly string[], OperationError>;
    /** Which of `paths` (worktree-relative) git ignores, as `git check-ignore` says: the ones a
     * browser listing what git shows will not list. */
    readonly ignoredPaths: (
      repository: Repository,
      paths: readonly string[],
    ) => Effect.Effect<readonly string[], OperationError>;
    /** What of `under` (a file or folder relative to the worktree) neither a commit nor the index
     * holds: what deleting it would lose. Sorted by path. */
    readonly unrecoverablePaths: (
      repository: Repository,
      under: string,
    ) => Effect.Effect<readonly UnrecoverablePath[], OperationError>;
  };
  readonly move: {
    /** `git mv` one path (a file or a folder) to a new path whose folder exists and where nothing
     * is: the rename staged. Never forced, so git refuses an untracked path and anything that would
     * be overwritten, in its own words. */
    readonly path: (
      repository: Repository,
      input: { readonly from: string; readonly to: string },
    ) => Effect.Effect<void, OperationError>;
  };
  readonly diff: {
    /** One file's diff as `git diff` writes it: the index against HEAD (`staged`), the working tree
     * against the index, or an untracked file against nothing. */
    readonly file: (
      repository: Repository,
      input: { readonly path: string; readonly staged: boolean; readonly untracked: boolean },
    ) => Effect.Effect<string, OperationError>;
  };
  readonly commit: {
    /** Add exactly these paths (new files and deletions included) and commit only them; anything
     * else staged stays staged. Answers the new commit's short hash. A refusal is the error, with
     * git's own words. */
    readonly paths: (
      repository: Repository,
      input: { readonly message: string; readonly paths: readonly string[] },
    ) => Effect.Effect<string | undefined, OperationError>;
    /** Add everything git does not ignore, deletions included, and commit it as `author`: unsigned
     * and with no hook run, whatever the user's configuration says, so nobody has to be there for
     * it. Answers the new commit's short hash. */
    readonly everything: (
      repository: Repository,
      input: { readonly message: string; readonly author: CommitAuthor },
    ) => Effect.Effect<string | undefined, OperationError>;
  };
  readonly patch: {
    /** Write every difference between HEAD and the working tree — staged and unstaged changes to
     * tracked files, and the named untracked files as new files — as one binary-safe patch at
     * `file`, and answer its size in bytes. Neither the index nor the working tree is touched. */
    readonly write: (
      repository: Repository,
      input: { readonly file: AbsolutePath; readonly untracked: readonly string[] },
    ) => Effect.Effect<number, OperationError>;
    /** Whether the patch applies to the working tree; `reverse` asks whether the working tree
     * holds exactly what the patch adds. Changes nothing. */
    readonly applies: (
      repository: Repository,
      input: { readonly file: AbsolutePath; readonly reverse: boolean },
    ) => Effect.Effect<boolean, OperationError>;
    /** Apply the patch with a three-way fallback (`git apply --3way`). A clean application is
     * unstaged again, so the files come back as working-tree changes; a conflicted one leaves the
     * index holding the conflict. */
    readonly apply: (
      repository: Repository,
      input: { readonly file: AbsolutePath },
    ) => Effect.Effect<PatchApplication, OperationError>;
  };
  readonly integration: {
    /** Conservative proof that `branch`'s content is in `base`: ancestry, then patch
     * equivalence, then a simulated merge that changes nothing (what a squash merge of several
     * commits leaves). Anything else is false; a failed lookup is not a proof. */
    readonly proven: (
      repository: Repository,
      input: { readonly branch: string; readonly base: string },
    ) => Effect.Effect<boolean, OperationError>;
  };
  readonly sync: {
    /** Deletes a local branch even when its commits look unmerged; the caller has proven the
     * content landed. */
    readonly deleteBranch: (repository: Repository, branch: string) => Effect.Effect<void, OperationError>;
    readonly fetchRemote: (repository: Repository, remote?: string) => Effect.Effect<void, OperationError>;
    /** `git push -u <remote> <branch>`: sends the branch and sets its upstream. Answers what git said
     * it did (the last line); a refusal is the error, with git's own words. */
    readonly push: (
      repository: Repository,
      input: { readonly remote: string; readonly branch: string },
    ) => Effect.Effect<string, OperationError>;
    /** `git pull --ff-only`: moves to the upstream's tip exactly when that is a fast-forward, and
     * fails rather than merging or rebasing anything else. */
    readonly pullFastForward: (repository: Repository) => Effect.Effect<void, OperationError>;
    /** `git merge --ff-only <to>`: moves HEAD to `to` exactly when that is a fast-forward. A
     * refusal (own commits, diverged history, uncommitted work a merge would clobber, a `to`
     * that is not something to merge) is the error's message — git's own answer is what the
     * caller reports. */
    readonly mergeFastForwardOnly: (
      repository: Repository,
      input: { readonly to: string },
    ) => Effect.Effect<void, OperationError>;
    /** `git switch <branch>`, or `git switch --create <branch> --no-track <base>` when creating;
     * a creation without a base branches from HEAD. `track` explicitly creates a local branch
     * tracking that remote ref instead of using `base`. */
    readonly switchToBranch: (
      repository: Repository,
      input: {
        readonly branch: string;
        readonly create?: boolean;
        readonly base?: string;
        readonly track?: string;
      },
    ) => Effect.Effect<void, OperationError>;
    /** `git branch --set-upstream-to`: what the branch is ahead of and behind, and pulls from. */
    readonly setUpstream: (
      repository: Repository,
      input: { readonly branch: string; readonly upstream: string },
    ) => Effect.Effect<void, OperationError>;
  };
  readonly clone: {
    /** A clone of `source` at `directory` that is a whole repository on its own: its objects
     * (hard links where the file system allows, never alternates), every remote of the source with
     * the remote refs the source had, the source's own configuration and `info/exclude`, and the
     * source itself as one more remote. No hooks are copied; `core.hooksPath` is. Nothing is
     * checked out and no branch exists yet: the caller switches to the one it wants. A clone that
     * cannot be finished is removed again. */
    readonly create: (input: {
      readonly source: Repository;
      readonly directory: AbsolutePath;
    }) => Effect.Effect<CloneInfo, OperationError>;
    /** The source repository the clone at `directory` was made from, as `create` wrote it down.
     * Fails unless `directory` is the top of a repository `create` made: not a directory inside
     * one, not a worktree linked to one, not any other repository. What `remove` refuses, said
     * before anything is done on the clone's behalf. */
    readonly sourceOf: (input: {
      readonly clone: Repository;
      readonly directory: AbsolutePath;
    }) => Effect.Effect<AbsolutePath, OperationError>;
    /** Put every local branch of the clone into its source, so removing the clone loses no
     * commit: under its own name when the source's branch can take it (it is new there, or only
     * behind), else under `corvi-kept/`. The source's remote refs move forward to the clone's
     * where the clone fetched later. */
    readonly returnBranches: (input: {
      readonly clone: Repository;
      readonly source: Repository;
    }) => Effect.Effect<readonly ReturnedBranch[], OperationError>;
    /** Delete the clone's directory. Refused as `sourceOf` refuses: a directory inside some other
     * repository is never deleted. */
    readonly remove: (input: {
      readonly clone: Repository;
      readonly directory: AbsolutePath;
    }) => Effect.Effect<void, OperationError>;
  };
  readonly worktree: {
    /** Every worktree attached to the repository (`git worktree list --porcelain`), main checkout first. */
    readonly list: (repository: Repository) => Effect.Effect<readonly WorktreeInfo[], OperationError>;
    readonly remove: (input: {
      readonly repository: Repository;
      readonly directory: AbsolutePath;
      readonly force: boolean;
    }) => Effect.Effect<void, OperationError>;
    /** Adds a linked worktree: for an existing local branch, creating one from `base`
     * (branches from HEAD when no base is given, without an upstream), or explicitly creating a
     * tracking branch from `track`. Never pass a remote ref as the attachment branch. */
    readonly add: (input: {
      readonly repository: Repository;
      readonly directory: AbsolutePath;
      readonly branch: string;
      readonly base?: string;
      readonly create: boolean;
      /** Create a local tracking branch from this remote ref, not from `base`. */
      readonly track?: string;
    }) => Effect.Effect<Repository, OperationError>;
    /** Put the tracked files back to HEAD (`git reset --hard`) and delete exactly the named
     * untracked files. Ignored files and untracked files not named are left alone. */
    readonly discardChanges: (
      repository: Repository,
      input: { readonly untracked: readonly string[] },
    ) => Effect.Effect<void, OperationError>;
  };
}

export class Service extends Context.Service<Service, Interface>()("corvi/GitService") {}
