/** Keeping a directory's history with nobody there: making it a repository, what is not committed
 * yet, and committing all of it. */
import { Effect } from "effect";

import type { AbsolutePath } from "@corvi/contracts/paths";
import type * as Git from "./git.ts";
import {
  mapGitError,
  NotARepository,
  type CommitEverythingOutcome,
  type Interface,
} from "./repositories-model.ts";
import { inspect, said } from "./repositories-shared.ts";

export const historyOperations = (
  git: Git.Interface,
): Pick<Interface, "initializeRepository" | "uncommittedPaths" | "latestCommit" | "commitEverything"> => {
  /** The directory's own repository, never one around it. */
  const ownRepository = Effect.fn("Repositories.ownRepository")(function* (
    directory: AbsolutePath,
    operation: "inspect" | "commit",
  ) {
    const repository = yield* inspect(git.repo.discoverTop(directory), directory, operation);
    return repository ?? (yield* new NotARepository({ directory }));
  });

  const initializeRepository = Effect.fn("Repositories.initializeRepository")(function* (
    directory: AbsolutePath,
  ) {
    const existing = yield* inspect(git.repo.discoverTop(directory), directory, "initialize");
    if (existing !== undefined) return "existing" as const;
    yield* mapGitError(git.repo.initialize(directory), { directory, operation: "initialize" });
    return "created" as const;
  });

  const uncommittedPaths = Effect.fn("Repositories.uncommittedPaths")(function* (directory: AbsolutePath) {
    const repository = yield* ownRepository(directory, "inspect");
    return yield* inspect(git.status.changedPaths(repository), directory);
  });

  const latestCommit = Effect.fn("Repositories.latestCommit")(function* (directory: AbsolutePath) {
    const repository = yield* ownRepository(directory, "inspect");
    return yield* inspect(git.history.latestCommit(repository), directory);
  });

  const commitEverything = Effect.fn("Repositories.commitEverything")(function* (input: {
    readonly directory: AbsolutePath;
    readonly message: string;
    readonly author: Git.CommitAuthor;
    readonly maxNewFileBytes: number;
  }) {
    const { directory, message, author, maxNewFileBytes } = input;
    const repository = yield* ownRepository(directory, "commit");
    const what = yield* inspect(git.status.inProgress(repository), directory, "commit");
    if (what !== undefined) return { _tag: "InProgress", what } satisfies CommitEverythingOutcome;
    const changed = yield* inspect(git.status.changedPaths(repository), directory, "commit");
    if (changed.length === 0) return { _tag: "Clean" } satisfies CommitEverythingOutcome;
    const files = changed.filter(
      ({ bytes, change }) => (change === "untracked" || change === "added") && bytes > maxNewFileBytes,
    );
    if (files.length > 0) return { _tag: "TooLarge", files } satisfies CommitEverythingOutcome;
    const hash = yield* said(git.commit.everything(repository, { message, author }), directory, "commit");
    return {
      _tag: "Committed",
      ...(hash === undefined ? {} : { hash }),
    } satisfies CommitEverythingOutcome;
  });

  return { initializeRepository, uncommittedPaths, latestCommit, commitEverything };
};
