/** Reading a checkout and its branches and remote, and the fast-forwards that only move a branch. */
import { Effect } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import * as Git from "./git.ts";
import {
  CheckoutError,
  isClean,
  mapGitError,
  type CheckoutInspection,
  type ForwardOutcome,
  type UpstreamFacts,
} from "./repositories-model.ts";

import { discoverIn, inspect } from "./repositories-shared.ts";
import type { Interface } from "./repositories-model.ts";

export const inspectionOperations = (
  git: Git.Interface,
): Pick<
  Interface,
  | "inspectCheckout"
  | "listWorktrees"
  | "resolveExistingBranch"
  | "fetchRemote"
  | "inspectUpstream"
  | "incomingCommits"
  | "defaultRemoteBranch"
  | "workingTreeDirty"
  | "pullFastForward"
  | "hasRemote"
  | "refExists"
  | "defaultBranch"
  | "fastForwardBranch"
> => {
  const discover = discoverIn(git);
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

  const listWorktrees = Effect.fn("Repositories.listWorktrees")(function* (directory: AbsolutePath) {
    const repository = yield* discover(directory, "inspect");
    return yield* inspect(git.worktree.list(repository), directory);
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

  const hasRemote = Effect.fn("Repositories.hasRemote")(function* (directory: AbsolutePath, remote?: string) {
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

  return {
    inspectCheckout,
    listWorktrees,
    resolveExistingBranch,
    fetchRemote,
    inspectUpstream,
    incomingCommits,
    defaultRemoteBranch,
    workingTreeDirty,
    pullFastForward,
    hasRemote,
    refExists,
    defaultBranch,
    fastForwardBranch,
  };
};
