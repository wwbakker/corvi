/** Checkout work on concrete locations, over the Git adapter. */
import { Effect, Layer } from "effect";

import * as Git from "./git.ts";
import { inspectionOperations } from "./repositories-inspect.ts";
import { historyOperations } from "./repositories-history.ts";
import { removalOperations } from "./repositories-removal.ts";
import { cloneOperations } from "./repositories-clones.ts";
import { worktreeOperations } from "./repositories-worktrees.ts";
import { workOperations } from "./repositories-work.ts";
import { Repositories } from "./repositories-model.ts";

export {
  CheckoutError,
  NotARepository,
  Repositories,
  parseStatus,
  parseWorktrees,
  parseWorktreeList,
  type ApplyOutcome,
  type BranchCleanup,
  type CapturedWork,
  type ChangedPath,
  type CheckoutInspection,
  type CommitEverythingOutcome,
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
  type UnrecoverablePath,
  type UnrecoverableReason,
  type UpstreamFacts,
  type WorktreeInfo,
  type WorktreeRecord,
} from "./repositories-model.ts";

export const layer = Layer.effect(
  Repositories,
  Effect.gen(function* () {
    const git = yield* Git.Service;
    const inspection = inspectionOperations(git);
    return {
      ...inspection,
      ...removalOperations(git),
      ...worktreeOperations(git, inspection),
      ...cloneOperations(git, inspection),
      ...workOperations(git),
      ...historyOperations(git),
    };
  }),
);
