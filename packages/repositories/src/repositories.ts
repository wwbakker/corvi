/** Checkout work on concrete locations, over the Git adapter. */
import { Effect, Layer } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import * as Git from "./git.ts";
import {
  CheckoutError,
  NotARepository,
  Repositories,
  isClean,
  mapGitError,
  pathList,
  type ApplyOutcome,
  type CapturedWork,
  type ChangedPath,
  type CheckoutInspection,
  type DiscardOutcome,
  type ForwardOutcome,
  type LocalChanges,
  type RemovalAssessment,
  type RemovalReason,
  type UpstreamFacts,
} from "./repositories-model.ts";

export {
  CheckoutError,
  NotARepository,
  Repositories,
  parseStatus,
  parseWorktrees,
  type ApplyOutcome,
  type BranchCleanup,
  type CapturedWork,
  type ChangedPath,
  type CheckoutInspection,
  type DiscardOutcome,
  type ExistingBranch,
  type ForwardOutcome,
  type InPlaceOutcome,
  type IncomingCommit,
  type Interface,
  type LocalChanges,
  type ParsedStatus,
  type ParsedWorktree,
  type PathChange,
  type RemovalAssessment,
  type RemovalReason,
  type StatusEntry,
  type UpstreamFacts,
} from "./repositories-model.ts";

export const layer = Layer.effect(
  Repositories,
  Effect.gen(function* () {
    const git = yield* Git.Service;

    const discover = Effect.fn("Repositories.discover")(function* (
      directory: AbsolutePath,
      operation: CheckoutError["operation"],
    ) {
      const repository = yield* mapGitError(git.repo.discover(directory), {
        directory,
        operation,
        message: "could not read the repository",
      });
      if (!repository) return yield* new NotARepository({ directory });
      return repository;
    });

    const inspectCheckout = Effect.fn("Repositories.inspectCheckout")(function* (directory: AbsolutePath) {
      const repository = yield* mapGitError(git.repo.discover(directory), {
        directory,
        operation: "inspect",
        message: "could not read the checkout",
      });
      if (!repository) return { _tag: "Missing" } satisfies CheckoutInspection;
      const observed = yield* mapGitError(
        Effect.all([git.history.branch(repository), git.history.head(repository)]),
        { directory, operation: "inspect", message: "could not read the checkout" },
      );
      const [branch, head] = observed;
      return { _tag: "Present", branch, head } satisfies CheckoutInspection;
    });

    const resolveExistingBranch = Effect.fn("Repositories.resolveExistingBranch")(function* (
      directory: AbsolutePath,
      name: string,
    ) {
      const repository = yield* discover(directory, "inspect");
      return yield* mapGitError(git.history.resolveExistingBranch(repository, name), {
        directory,
        operation: "inspect",
      });
    });

    const fetchRemote = Effect.fn("Repositories.fetchRemote")(function* (
      directory: AbsolutePath,
      remote?: string,
    ) {
      const repository = yield* discover(directory, "fetch");
      // The Git answer is the explanation here ("could not resolve host" and friends), and it is
      // what an update's journal shows — the wrapped message would say only "fetch failed".
      yield* mapGitError(git.sync.fetchRemote(repository, remote), { directory, operation: "fetch" });
    });

    const inspectUpstream = Effect.fn("Repositories.inspectUpstream")(function* (directory: AbsolutePath) {
      const repository = yield* discover(directory, "inspect");
      const counts = yield* inspect(git.history.upstream(repository), directory);
      const tip = yield* inspect(git.history.upstreamTip(repository), directory);
      const remoteUrl = yield* inspect(git.repo.remoteUrl(repository), directory);
      return {
        ahead: counts._tag === "Counted" ? counts.ahead : 0,
        behind: counts._tag === "Counted" ? counts.behind : 0,
        ...(tip ? { tip } : {}),
        ...(remoteUrl ? { remoteUrl } : {}),
      } satisfies UpstreamFacts;
    });

    const incomingCommits = Effect.fn("Repositories.incomingCommits")(function* (directory: AbsolutePath) {
      const repository = yield* discover(directory, "inspect");
      return yield* inspect(git.history.upstreamCommits(repository), directory);
    });

    const defaultRemoteBranch = Effect.fn("Repositories.defaultRemoteBranch")(function* (
      directory: AbsolutePath,
    ) {
      const repository = yield* discover(directory, "inspect");
      return yield* inspect(git.history.defaultRemoteBranch(repository), directory);
    });

    const workingTreeDirty = Effect.fn("Repositories.workingTreeDirty")(function* (directory: AbsolutePath) {
      const repository = yield* discover(directory, "inspect");
      return !isClean(yield* inspect(git.status.workingTree(repository), directory));
    });

    const pullFastForward = Effect.fn("Repositories.pullFastForward")(function* (directory: AbsolutePath) {
      const repository = yield* discover(directory, "pull");
      // As with the fetch above: git's own answer ("Not possible to fast-forward") is what the
      // user needs to read, and the journal is where it lands.
      yield* mapGitError(git.sync.pullFastForward(repository), { directory, operation: "pull" });
    });

    const hasRemote = Effect.fn("Repositories.hasRemote")(function* (
      directory: AbsolutePath,
      remote?: string,
    ) {
      const repository = yield* discover(directory, "inspect");
      return yield* inspect(git.repo.hasRemote(repository, remote), directory);
    });

    const refExists = Effect.fn("Repositories.refExists")(function* (directory: AbsolutePath, ref: string) {
      const repository = yield* discover(directory, "inspect");
      return yield* inspect(git.history.refExists(repository, ref), directory);
    });

    const defaultBranch = Effect.fn("Repositories.defaultBranch")(function* (directory: AbsolutePath) {
      const repository = yield* discover(directory, "inspect");
      return yield* inspect(git.history.defaultBranch(repository), directory);
    });

    const fastForwardBranch = Effect.fn("Repositories.fastForwardBranch")(function* (input: {
      readonly directory: AbsolutePath;
      readonly to: string;
    }) {
      const repository = yield* discover(input.directory, "pull");
      const before = yield* inspect(git.history.head(repository), input.directory);
      // Git's own refusal is the explanation here — "Not possible to fast-forward", "not
      // something we can merge", "would be overwritten by merge" — and it is an outcome, not an
      // error: the checkout is left exactly as it was, which is the refresh's whole promise.
      const merged = yield* mapGitError(git.sync.mergeFastForwardOnly(repository, { to: input.to }), {
        directory: input.directory,
        operation: "merge",
      }).pipe(Effect.result);
      if (merged._tag === "Failure") {
        // A refusal is an outcome; a fast-forward that was possible and still failed is not.
        // Ancestry decides — with the one exception the promise names: git declines to
        // fast-forward over uncommitted work it would clobber, and that refusal is possible *and*
        // deliberate. A dirty tree is `LeftAlone` with git's verdict; only a clean tree that
        // could have moved and did not is broken infrastructure.
        const possible = yield* git.history
          .isAncestor(repository, { ancestor: before ?? "", descendant: input.to })
          .pipe(Effect.catch(() => Effect.succeed(false)));
        const dirty = possible
          ? yield* git.status.workingTree(repository).pipe(
              Effect.map((tree) => !isClean(tree)),
              Effect.catch(() => Effect.succeed(false)),
            )
          : false;
        if (possible && !dirty)
          return yield* new CheckoutError({
            operation: "merge",
            directory: input.directory,
            message: merged.failure.message,
            cause: merged.failure,
          });
        return { _tag: "LeftAlone", reason: merged.failure.message } satisfies ForwardOutcome;
      }
      const after = yield* inspect(git.history.head(repository), input.directory);
      return (
        before === after ? { _tag: "Current" } : { _tag: "Advanced", to: input.to }
      ) satisfies ForwardOutcome;
    });

    const removeWorktree = Effect.fn("Repositories.removeWorktree")(function* (input: {
      readonly worktree: AbsolutePath;
      readonly force: boolean;
    }) {
      const repository = yield* discover(input.worktree, "remove-worktree");
      yield* mapGitError(git.worktree.remove({ repository, directory: input.worktree, force: input.force }), {
        directory: input.worktree,
        operation: "remove-worktree",
        message: "could not remove the worktree",
      });
    });

    const inspect = <A>(
      effect: Effect.Effect<A, Git.OperationError>,
      directory: AbsolutePath,
      operation: CheckoutError["operation"] = "inspect",
    ): Effect.Effect<A, CheckoutError> =>
      mapGitError(effect, { directory, operation, message: "could not read the checkout" });

    const assessRemoval = Effect.fn("Repositories.assessRemoval")(function* (input: {
      readonly worktree: AbsolutePath;
      readonly branch?: string;
      readonly uncommittedWorkCaptured?: boolean;
    }) {
      const repository = yield* discover(input.worktree, "inspect");
      const head = yield* inspect(git.history.head(repository), input.worktree);
      const tree = input.uncommittedWorkCaptured
        ? { tracked: [], untracked: [] }
        : yield* inspect(git.status.workingTree(repository), input.worktree);
      if (tree.tracked.length > 0)
        return {
          _tag: "Unsafe",
          reasons: [
            {
              code: "dirty-worktree",
              kind: "hard",
              text: `uncommitted changes: ${pathList(tree.tracked)}`,
              facts: `dirty:${head ?? "unborn"}`,
            },
          ],
        } satisfies RemovalAssessment;
      // Untracked files are often what a local run leaves behind; the user may discard them, and
      // the acknowledgement names the exact list, so a file that appears afterwards asks again.
      const untracked: readonly RemovalReason[] =
        tree.untracked.length > 0
          ? [
              {
                code: "untracked",
                kind: "forceable",
                text: `untracked files: ${pathList(tree.untracked)}`,
                facts: `untracked:${head ?? "unborn"}:${[...tree.untracked].sort().join("\0")}`,
              },
            ]
          : [];
      const withUntracked = (assessment: RemovalAssessment): RemovalAssessment => {
        if (untracked.length === 0) return assessment;
        return assessment._tag === "Safe"
          ? { _tag: "NeedsAcknowledgement", reasons: untracked }
          : assessment._tag === "NeedsAcknowledgement"
            ? { _tag: "NeedsAcknowledgement", reasons: [...untracked, ...assessment.reasons] }
            : assessment;
      };

      const commits: Effect.Effect<RemovalAssessment, CheckoutError> = Effect.gen(function* () {
        // Where merges land: the remote's default branch, or a local main/master without a remote.
        const base = yield* inspect(git.history.defaultBranch(repository), input.worktree);
        const proven = (branch: string): Effect.Effect<boolean, CheckoutError> =>
          base
            ? inspect(git.integration.proven(repository, { branch, base }), input.worktree)
            : Effect.succeed(false);

        if (!input.branch)
          return {
            _tag: "NeedsAcknowledgement",
            reasons: [
              {
                code: "unpushed",
                kind: "forceable",
                text: "a detached checkout",
                facts: `detached:${head ?? "unborn"}`,
              },
            ],
          } satisfies RemovalAssessment;

        const upstream = yield* inspect(git.history.upstream(repository), input.worktree);
        if (upstream._tag === "Counted" && upstream.ahead > 0) {
          if (yield* proven(input.branch)) return { _tag: "Safe" } satisfies RemovalAssessment;
          return {
            _tag: "NeedsAcknowledgement",
            reasons: [
              {
                code: "unpushed",
                kind: "forceable",
                text: `${upstream.ahead} unpushed commit(s)`,
                facts: `unpushed:${head ?? "unborn"}:${upstream.ahead}`,
              },
            ],
          } satisfies RemovalAssessment;
        }
        if (upstream._tag === "Counted") return { _tag: "Safe" } satisfies RemovalAssessment;
        if (yield* proven(input.branch)) return { _tag: "Safe" } satisfies RemovalAssessment;
        return {
          _tag: "NeedsAcknowledgement",
          reasons: [
            {
              code: "unpushed",
              kind: "forceable",
              text:
                upstream._tag === "Unavailable"
                  ? "the upstream comparison is unavailable"
                  : "commits that were never pushed",
              facts: `unpushed:${head ?? "unborn"}:none`,
            },
          ],
        } satisfies RemovalAssessment;
      });
      return withUntracked(yield* commits);
    });

    const removeBranchIfIntegrated = Effect.fn("Repositories.removeBranchIfIntegrated")(function* (input: {
      readonly repository: AbsolutePath;
      readonly branch: string;
    }) {
      const repository = yield* discover(input.repository, "remove-worktree");
      const exists = (): Effect.Effect<boolean, CheckoutError> =>
        inspect(git.history.branchExists(repository, input.branch), input.repository);
      const base = yield* inspect(git.history.defaultBranch(repository), input.repository);
      const integrated = base
        ? yield* inspect(git.integration.proven(repository, { branch: input.branch, base }), input.repository)
        : false;
      if (integrated) {
        const deleted = yield* git.sync.deleteBranch(repository, input.branch).pipe(Effect.result);
        if (deleted._tag === "Success") return "deleted" as const;
        return (yield* exists()) ? ("kept" as const) : ("absent" as const);
      }
      return (yield* exists()) ? ("kept" as const) : ("absent" as const);
    });

    const provisionLinkedWorktree = Effect.fn("Repositories.provisionLinkedWorktree")(function* (input: {
      readonly source: AbsolutePath;
      readonly directory: AbsolutePath;
      readonly branch: string;
      readonly base?: string;
      readonly createMissing: boolean;
    }) {
      const repository = yield* discover(input.source, "add-worktree");
      // Never switch an existing destination: it may hold user work or a detached HEAD. The
      // caller verifies its expected local branch before reporting success or refreshing it.
      const existing = yield* inspect(git.repo.discover(input.directory), input.source);
      if (existing) return;
      // An explicit remote ref passed straight to worktree add detaches HEAD. Resolve it first,
      // and request tracking creation only when the corresponding local branch is absent.
      if (!input.createMissing) {
        const selected = yield* resolveExistingBranch(input.source, input.branch);
        const local = yield* inspect(git.history.branchExists(repository, selected.branch), input.source);
        yield* inspect(
          git.worktree.add({
            repository,
            directory: input.directory,
            branch: selected.branch,
            create: false,
            ...(!local && selected.remoteRef ? { track: selected.remoteRef } : {}),
          }),
          input.source,
        );
        return;
      }
      const attachable = yield* inspect(git.history.branchExists(repository, input.branch), input.source);
      if (attachable) {
        yield* inspect(
          git.worktree.add({
            repository,
            directory: input.directory,
            branch: input.branch,
            create: false,
          }),
          input.source,
        );
        return;
      }
      const base = input.base ?? (yield* inspect(git.history.defaultBranch(repository), input.source));
      yield* inspect(
        git.worktree.add({
          repository,
          directory: input.directory,
          branch: input.branch,
          create: true,
          ...(base ? { base } : {}),
        }),
        input.source,
      );
    });

    const provisionInPlace = Effect.fn("Repositories.provisionInPlace")(function* (input: {
      readonly source: AbsolutePath;
      readonly branch: string;
      readonly base?: string;
      readonly createMissing: boolean;
    }) {
      const repository = yield* discover(input.source, "switch");
      const selected = !input.createMissing
        ? yield* resolveExistingBranch(input.source, input.branch)
        : undefined;
      const branch = selected?.branch ?? input.branch;
      const current = yield* inspect(git.history.branch(repository), input.source);
      if (current === branch) return "already" as const;
      if (!isClean(yield* inspect(git.status.workingTree(repository), input.source)))
        return "skipped-dirty" as const;
      if (!input.createMissing) {
        // Attach the resolved local name; an explicit remote ref is not a switchable branch.
        const local = yield* inspect(git.history.branchExists(repository, branch), input.source);
        yield* inspect(
          git.sync.switchToBranch(repository, {
            branch,
            ...(!local && selected?.remoteRef ? { track: selected.remoteRef } : {}),
          }),
          input.source,
        );
        return "switched" as const;
      }
      const exists = yield* inspect(git.history.branchExists(repository, input.branch), input.source);
      if (exists) {
        yield* inspect(git.sync.switchToBranch(repository, { branch: input.branch }), input.source);
        return "switched" as const;
      }
      const base = input.base ?? (yield* inspect(git.history.defaultBranch(repository), input.source));
      yield* inspect(
        git.sync.switchToBranch(repository, {
          branch: input.branch,
          create: true,
          ...(base ? { base } : {}),
        }),
        input.source,
      );
      return "created" as const;
    });

    const operating = <A>(
      effect: Effect.Effect<A, Git.OperationError>,
      directory: AbsolutePath,
      operation: "capture" | "discard" | "apply",
    ): Effect.Effect<A, CheckoutError> => mapGitError(effect, { directory, operation });

    /** A git refusal in its own words: the operation's message is what the caller shows. */
    const said = <A>(
      effect: Effect.Effect<A, Git.OperationError>,
      directory: AbsolutePath,
      operation: CheckoutError["operation"],
    ): Effect.Effect<A, CheckoutError> => mapGitError(effect, { directory, operation, exitCode: true });

    const inspectLocalChanges = Effect.fn("Repositories.inspectLocalChanges")(function* (
      directory: AbsolutePath,
    ) {
      const repository = yield* discover(directory, "inspect");
      const status = yield* said(git.status.branchStatus(repository), directory, "inspect");
      return {
        files: status.entries,
        upstream: status.upstream,
        ...(status.ahead !== undefined ? { ahead: status.ahead } : {}),
      } satisfies LocalChanges;
    });

    const countCommitsSince = Effect.fn("Repositories.countCommitsSince")(function* (input: {
      readonly directory: AbsolutePath;
      readonly from: string;
    }) {
      const repository = yield* discover(input.directory, "inspect");
      return yield* inspect(git.history.countCommitsSince(repository, input.from), input.directory);
    });

    const diffFile = Effect.fn("Repositories.diffFile")(function* (input: {
      readonly directory: AbsolutePath;
      readonly path: string;
      readonly staged: boolean;
      readonly untracked: boolean;
    }) {
      const repository = yield* discover(input.directory, "diff");
      return yield* said(
        git.diff.file(repository, { path: input.path, staged: input.staged, untracked: input.untracked }),
        input.directory,
        "diff",
      );
    });

    const commitPaths = Effect.fn("Repositories.commitPaths")(function* (input: {
      readonly directory: AbsolutePath;
      readonly message: string;
      readonly paths: readonly string[];
    }) {
      const repository = yield* discover(input.directory, "commit");
      const hash = yield* said(
        git.commit.paths(repository, { message: input.message, paths: input.paths }),
        input.directory,
        "commit",
      );
      return hash ? { hash } : {};
    });

    const pushBranch = Effect.fn("Repositories.pushBranch")(function* (input: {
      readonly directory: AbsolutePath;
      readonly fallbackBranch: string;
    }) {
      const repository = yield* discover(input.directory, "push");
      const branch =
        (yield* inspect(git.history.branch(repository), input.directory, "push")) ?? input.fallbackBranch;
      const summary = yield* said(
        git.sync.push(repository, { remote: "origin", branch }),
        input.directory,
        "push",
      );
      return { summary };
    });

    const captureWork = Effect.fn("Repositories.captureWork")(function* (input: {
      readonly directory: AbsolutePath;
      readonly patchFile: AbsolutePath;
    }) {
      const repository = yield* discover(input.directory, "capture");
      const files = yield* operating(git.status.changedPaths(repository), input.directory, "capture");
      if (files.length === 0) return { _tag: "Clean" } satisfies CapturedWork;
      const conflicted = files.filter((file) => file.change === "conflicted").map((file) => file.path);
      if (conflicted.length > 0) return { _tag: "Conflicted", files: conflicted } satisfies CapturedWork;
      const base = yield* inspect(git.history.head(repository), input.directory, "capture");
      if (!base)
        return yield* new CheckoutError({
          operation: "capture",
          directory: input.directory,
          message: "nothing is committed yet: there is no commit to capture the work against",
        });
      const branch = yield* inspect(git.history.branch(repository), input.directory, "capture");
      const untracked = files.filter((file) => file.change === "untracked").map((file) => file.path);
      const patchBytes = yield* operating(
        git.patch.write(repository, { file: input.patchFile, untracked }),
        input.directory,
        "capture",
      );
      return {
        _tag: "Captured",
        base,
        ...(branch ? { branch } : {}),
        files,
        patchBytes,
      } satisfies CapturedWork;
    });

    const discardWork = Effect.fn("Repositories.discardWork")(function* (input: {
      readonly directory: AbsolutePath;
      readonly patchFile: AbsolutePath;
      readonly files: readonly ChangedPath[];
    }) {
      const repository = yield* discover(input.directory, "discard");
      // Fresh facts, not the capture's: a file edited or added since then is not in the patch,
      // and discarding it would lose it.
      const now = yield* operating(git.status.changedPaths(repository), input.directory, "discard");
      const captured = new Set(input.files.map((file) => file.path));
      const added = now.filter((file) => !captured.has(file.path)).map((file) => file.path);
      if (added.length > 0)
        return {
          _tag: "Changed",
          reason: `changed since it was captured: ${pathList(added)}`,
        } satisfies DiscardOutcome;
      const held = yield* operating(
        git.patch.applies(repository, { file: input.patchFile, reverse: true }),
        input.directory,
        "discard",
      );
      if (!held)
        return {
          _tag: "Changed",
          reason: "the checkout no longer holds exactly the captured work",
        } satisfies DiscardOutcome;
      const untracked = now.filter((file) => file.change === "untracked").map((file) => file.path);
      yield* operating(git.worktree.discardChanges(repository, { untracked }), input.directory, "discard");
      return { _tag: "Discarded" } satisfies DiscardOutcome;
    });

    const applyWork = Effect.fn("Repositories.applyWork")(function* (input: {
      readonly directory: AbsolutePath;
      readonly patchFile: AbsolutePath;
    }) {
      const repository = yield* discover(input.directory, "apply");
      const before = yield* operating(git.status.changedPaths(repository), input.directory, "apply");
      if (before.length > 0)
        return { _tag: "NotClean", files: before.map((file) => file.path) } satisfies ApplyOutcome;
      const applied = yield* operating(
        git.patch.apply(repository, { file: input.patchFile }),
        input.directory,
        "apply",
      );
      if (applied._tag === "Applied") return { _tag: "Applied" } satisfies ApplyOutcome;
      // A three-way merge that could not settle a file leaves it conflicted; a patch git refused
      // outright changed nothing.
      const after = yield* operating(git.status.changedPaths(repository), input.directory, "apply");
      const conflicted = after.filter((file) => file.change === "conflicted").map((file) => file.path);
      return (
        conflicted.length > 0
          ? { _tag: "Conflicts", files: conflicted }
          : { _tag: "Rejected", reason: applied.message }
      ) satisfies ApplyOutcome;
    });

    return {
      inspectLocalChanges,
      countCommitsSince,
      diffFile,
      commitPaths,
      pushBranch,
      captureWork,
      discardWork,
      applyWork,
      inspectCheckout,
      resolveExistingBranch,
      fetchRemote,
      inspectUpstream,
      incomingCommits,
      defaultRemoteBranch,
      hasRemote,
      refExists,
      defaultBranch,
      workingTreeDirty,
      pullFastForward,
      fastForwardBranch,
      assessRemoval,
      removeBranchIfIntegrated,
      provisionLinkedWorktree,
      provisionInPlace,
      removeWorktree,
    };
  }),
);
