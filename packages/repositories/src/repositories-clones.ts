/** A change's checkout as a clone: a whole repository of its own, made from the source and
 * returned to it. */
import { Effect } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import * as Git from "./git.ts";
import { CheckoutError, mapGitError } from "./repositories-model.ts";

import { discoverIn, inspect } from "./repositories-shared.ts";
import type { Interface } from "./repositories-model.ts";

/** What the clone's branch starts as: a branch created at a ref, or one tracking a remote's. */
type Start =
  | { readonly _tag: "At"; readonly branch: string; readonly ref: string; readonly upstream?: string }
  | { readonly _tag: "Tracking"; readonly branch: string; readonly remoteRef: string };

export const cloneOperations = (
  git: Git.Interface,
  deps: Pick<Interface, "resolveExistingBranch">,
): Pick<Interface, "provisionClone" | "removeClone" | "checkoutRef" | "fetchCloneSource"> => {
  const discover = discoverIn(git);
  const { resolveExistingBranch } = deps;

  const provisionClone = Effect.fn("Repositories.provisionClone")(function* (input: {
    readonly source: AbsolutePath;
    readonly directory: AbsolutePath;
    readonly branch: string;
    readonly base?: string;
    readonly createMissing: boolean;
  }) {
    const source = yield* discover(input.source, "add-worktree");
    // Never touch an existing destination: it may hold user work. The caller verifies its
    // expected branch before reporting success or refreshing it.
    const existing = yield* inspect(git.repo.discover(input.directory), input.source);
    if (existing) return "existing" as const;

    // What to check out is decided from the source before anything is made, so a branch that
    // exists nowhere fails with nothing to clean up.
    const selected = input.createMissing
      ? undefined
      : yield* resolveExistingBranch(input.source, input.branch);
    const name = selected?.branch ?? input.branch;
    const local = yield* inspect(git.history.branchExists(source, name), input.source);
    if (!input.createMissing && !local && selected?.remoteRef === undefined)
      return yield* new CheckoutError({
        operation: "add-worktree",
        directory: input.directory,
        message: `no branch ${input.branch} in ${input.source}`,
      });
    const base = local
      ? undefined
      : (input.base ?? (yield* inspect(git.history.defaultBranch(source), input.source)));

    const made = yield* mapGitError(git.clone.create({ source, directory: input.directory }), {
      directory: input.directory,
      operation: "add-worktree",
    });
    const clone = made.repository;
    const has = (ref: string): Effect.Effect<boolean, CheckoutError> =>
      inspect(git.history.refExists(clone, ref), input.directory);
    const ofSource = (branch: string): string => `${made.sourceRemote}/${branch}`;

    const start = Effect.gen(function* (): Effect.fn.Return<Start, CheckoutError> {
      if (local) {
        // The source's branch, commits it never pushed included; measured against the remote's
        // branch of that name when there is one, as it is in the source.
        const upstream = `origin/${name}`;
        return {
          _tag: "At",
          branch: name,
          ref: ofSource(name),
          ...((yield* has(upstream)) ? { upstream } : {}),
        };
      }
      if (!input.createMissing && selected?.remoteRef !== undefined)
        return { _tag: "Tracking", branch: name, remoteRef: selected.remoteRef };
      // A base is a ref the source could resolve: a remote's branch reads the same here, and a
      // branch of the source's own is under the source's remote. No base is the source's HEAD.
      const wanted = base ?? "HEAD";
      const ref = base !== undefined && (yield* has(wanted)) ? wanted : ofSource(wanted);
      return { _tag: "At", branch: name, ref };
    });

    const checkOut = Effect.gen(function* () {
      const from = yield* start;
      if (from._tag === "Tracking") {
        yield* mapGitError(git.sync.switchToBranch(clone, { branch: from.branch, track: from.remoteRef }), {
          directory: input.directory,
          operation: "add-worktree",
        });
        return;
      }
      yield* mapGitError(
        git.sync.switchToBranch(clone, { branch: from.branch, create: true, base: from.ref }),
        { directory: input.directory, operation: "add-worktree" },
      );
      if (from.upstream !== undefined)
        yield* mapGitError(git.sync.setUpstream(clone, { branch: from.branch, upstream: from.upstream }), {
          directory: input.directory,
          operation: "add-worktree",
        });
    });
    // A clone with nothing checked out is no checkout: it goes again, so the retry starts clean.
    // Nothing is lost with it, since it was made a moment ago and holds only what the source has.
    yield* checkOut.pipe(
      Effect.onError(() => git.clone.remove({ clone, directory: input.directory }).pipe(Effect.ignore)),
    );
    return "created" as const;
  });

  const removeClone = Effect.fn("Repositories.removeClone")(function* (input: {
    readonly clone: AbsolutePath;
  }) {
    const refuse = (message: string): CheckoutError =>
      new CheckoutError({ operation: "remove-worktree", directory: input.clone, message });
    const clone = yield* discover(input.clone, "remove-worktree");
    // Refused before anything is done for it: a folder inside a clone, or a worktree linked to
    // one, would otherwise have the clone's branches written into the source and then stay.
    const sourcePath = yield* mapGitError(git.clone.sourceOf({ clone, directory: input.clone }), {
      directory: input.clone,
      operation: "remove-worktree",
    });
    const source = yield* inspect(git.repo.discover(sourcePath), input.clone);
    if (source === undefined)
      return yield* refuse(
        `the repository it was cloned from, ${sourcePath}, is gone: its commits would have nowhere to go`,
      );
    const returned = yield* mapGitError(git.clone.returnBranches({ clone, source }), {
      directory: input.clone,
      operation: "remove-worktree",
      message: "could not put the clone's branches into its repository",
    });
    yield* mapGitError(git.clone.remove({ clone, directory: input.clone }), {
      directory: input.clone,
      operation: "remove-worktree",
    });
    return returned;
  });

  const checkoutRef = Effect.fn("Repositories.checkoutRef")(function* (input: {
    readonly directory: AbsolutePath;
    readonly ref: string;
  }) {
    const clone = yield* discover(input.directory, "inspect");
    const has = (ref: string): Effect.Effect<boolean, CheckoutError> =>
      inspect(git.history.refExists(clone, ref), input.directory);
    if (yield* has(input.ref)) return input.ref;
    // Only a clone has the source's branches under another name: anywhere else a ref that does
    // not resolve is simply not there.
    const isClone = yield* git.clone
      .sourceOf({ clone, directory: input.directory })
      .pipe(Effect.match({ onFailure: () => false, onSuccess: () => true }));
    if (!isClone) return input.ref;
    // A branch of the source's own: under the source's remote, which is `origin` when the source
    // has no remote itself.
    for (const remote of [Git.CLONE_SOURCE_REMOTE, "origin"]) {
      const there = `${remote}/${input.ref}`;
      if (yield* has(there)) return there;
    }
    return input.ref;
  });

  const fetchCloneSource = Effect.fn("Repositories.fetchCloneSource")(function* (clone: AbsolutePath) {
    const repository = yield* discover(clone, "fetch");
    if (!(yield* inspect(git.repo.hasRemote(repository, Git.CLONE_SOURCE_REMOTE), clone))) return;
    yield* mapGitError(git.sync.fetchRemote(repository, Git.CLONE_SOURCE_REMOTE), {
      directory: clone,
      operation: "fetch",
    });
  });

  return { provisionClone, removeClone, checkoutRef, fetchCloneSource };
};
