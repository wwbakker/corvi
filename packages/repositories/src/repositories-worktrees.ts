/** Provisioning a change's checkout: a linked worktree, or the repository's own checkout in place. */
import { Effect } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import * as Git from "./git.ts";
import { isClean } from "./repositories-model.ts";

import { discoverIn, inspect } from "./repositories-shared.ts";
import type { Interface } from "./repositories-model.ts";

export const worktreeOperations = (
  git: Git.Interface,
  deps: Pick<Interface, "resolveExistingBranch">,
): Pick<Interface, "provisionLinkedWorktree" | "provisionInPlace"> => {
  const discover = discoverIn(git);
  const { resolveExistingBranch } = deps;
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

  return { provisionLinkedWorktree, provisionInPlace };
};
