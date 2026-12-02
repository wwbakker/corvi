/** Removing a worktree and its branch, and the safety assessment that decides whether that loses anything. */
import { Effect } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import * as Git from "./git.ts";
import {
  CheckoutError,
  mapGitError,
  pathList,
  type RemovalAssessment,
  type RemovalReason,
} from "./repositories-model.ts";

import { discoverIn, inspect } from "./repositories-shared.ts";
import type { Interface } from "./repositories-model.ts";

export const removalOperations = (
  git: Git.Interface,
): Pick<Interface, "removeWorktree" | "assessRemoval" | "removeBranchIfIntegrated"> => {
  const discover = discoverIn(git);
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

  return { removeWorktree, assessRemoval, removeBranchIfIntegrated };
};
