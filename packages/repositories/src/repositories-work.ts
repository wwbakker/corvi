/** The review and shelving work on a checkout: local changes, diffs, commits, pushes, and capturing, discarding and applying work. */
import { Effect } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import * as Git from "./git.ts";
import {
  CheckoutError,
  pathList,
  type ApplyOutcome,
  type CapturedWork,
  type ChangedPath,
  type DiscardOutcome,
  type LocalChanges,
} from "./repositories-model.ts";

import { discoverIn, inspect, operating, said } from "./repositories-shared.ts";
import type { Interface } from "./repositories-model.ts";

export const workOperations = (
  git: Git.Interface,
): Pick<
  Interface,
  | "inspectLocalChanges"
  | "countCommitsSince"
  | "listFiles"
  | "ignoredPaths"
  | "unrecoverablePaths"
  | "movePath"
  | "diffFile"
  | "commitPaths"
  | "pushBranch"
  | "captureWork"
  | "discardWork"
  | "applyWork"
> => {
  const discover = discoverIn(git);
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

  const listFiles = Effect.fn("Repositories.listFiles")(function* (input: {
    readonly directory: AbsolutePath;
    readonly under: string;
  }) {
    const repository = yield* discover(input.directory, "inspect");
    return yield* inspect(git.status.listedFiles(repository, input.under), input.directory);
  });

  const ignoredPaths = Effect.fn("Repositories.ignoredPaths")(function* (input: {
    readonly directory: AbsolutePath;
    readonly paths: readonly string[];
  }) {
    const repository = yield* discover(input.directory, "inspect");
    return yield* inspect(git.status.ignoredPaths(repository, input.paths), input.directory);
  });

  const unrecoverablePaths = Effect.fn("Repositories.unrecoverablePaths")(function* (input: {
    readonly directory: AbsolutePath;
    readonly under: string;
  }) {
    const repository = yield* discover(input.directory, "inspect");
    return yield* inspect(git.status.unrecoverablePaths(repository, input.under), input.directory);
  });

  const movePath = Effect.fn("Repositories.movePath")(function* (input: {
    readonly directory: AbsolutePath;
    readonly from: string;
    readonly to: string;
  }) {
    const repository = yield* discover(input.directory, "move");
    yield* said(git.move.path(repository, { from: input.from, to: input.to }), input.directory, "move");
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
    listFiles,
    ignoredPaths,
    unrecoverablePaths,
    movePath,
    diffFile,
    commitPaths,
    pushBranch,
    captureWork,
    discardWork,
    applyWork,
  };
};
