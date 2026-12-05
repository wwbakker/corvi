/** The feedback orchestrator's vocabulary on the wire: what its tools read and do, and what the
 * Feedback page shows of it.
 *
 * The orchestrator is an agent that turns the feedback entries marked for automated pickup into
 * changes and starts an agent on each, a few at a time. The server owns the facts (which of its
 * changes are working, how many may be) and the cap; the agent owns the judgment (which entry
 * next, which would conflict, what runs alone). One orchestrator per workspace. */
import { Schema } from "effect";
import { FeedbackEntrySchema } from "./feedback.ts";

/** Where a change the orchestrator started stands. `working`: one of its agents is in a turn,
 * which is what holds a slot. `waiting`: none is — it wants its user, its workflow halted or
 * ended, or its pull request is open. `done`: the change was completed or cancelled. */
export const OrchestratedState = Schema.Literals(["working", "waiting", "done"]);
export type OrchestratedState = typeof OrchestratedState.Type;

/** One change the orchestrator started, with the entry it came from. */
export const OrchestratedChangeSchema = Schema.Struct({
  changeId: Schema.String,
  /** The feedback entry it was made from. */
  entryId: Schema.String,
  title: Schema.String,
  state: OrchestratedState,
});
export type OrchestratedChangeDto = typeof OrchestratedChangeSchema.Type;

/** The orchestrator's view of its workspace. `revision` names this exact answer: `await` given it
 * answers as soon as the answer would differ, so nothing that happened in between is missed. */
export const OrchestratorStatusSchema = Schema.Struct({
  workspace: Schema.String,
  /** How many changes may be working at once (the `orchestratorMaxActive` setting). */
  maxActive: Schema.Number,
  /** How many are: the changes in `working`. */
  active: Schema.Number,
  /** How many more may be started now; never below zero. */
  freeSlots: Schema.Number,
  /** The entries waiting to be picked up, oldest first. */
  queue: Schema.Array(FeedbackEntrySchema),
  /** The changes the orchestrator started and that are not done, oldest first. */
  changes: Schema.Array(OrchestratedChangeSchema),
  revision: Schema.String,
});
export type OrchestratorStatusDto = typeof OrchestratorStatusSchema.Type;

/** A start request: the entry to turn into a change. */
export const OrchestratorStartSchema = Schema.Struct({
  entry: Schema.String,
});
export type OrchestratorStartDto = typeof OrchestratorStartSchema.Type;

/** What a start answers: the change made, and whether its agent was started. A change that was
 * made but whose agent could not be started says why in `problem`; the change stays, and it does
 * not hold a slot. */
export const OrchestratorStartResultSchema = Schema.Struct({
  changeId: Schema.String,
  entryId: Schema.String,
  started: Schema.Boolean,
  problem: Schema.optional(Schema.String),
});
export type OrchestratorStartResultDto = typeof OrchestratorStartResultSchema.Type;

/** What an await answers: `changed` with the status as it is now, or `timeout` with the same
 * when nothing changed before the horizon — the cue to check in and await again. */
export const OrchestratorAwaitResultSchema = Schema.Struct({
  outcome: Schema.Literals(["changed", "timeout"]),
  status: OrchestratorStatusSchema,
});
export type OrchestratorAwaitResultDto = typeof OrchestratorAwaitResultSchema.Type;

/** The orchestrator's own pane, as the Feedback page shows it. `sessionId` is the host session
 * its terminal attaches to; absent while the orchestrator is not running. */
export const OrchestratorPaneSchema = Schema.Struct({
  workspace: Schema.String,
  running: Schema.Boolean,
  sessionId: Schema.optional(Schema.String),
  /** The terminal socket's URL path, while it runs. */
  socket: Schema.optional(Schema.String),
  /** What its reporter last said, while it runs and has said anything. */
  agentStatus: Schema.optional(Schema.Literals(["working", "waiting"])),
  /** The harness profile it runs in. */
  harness: Schema.optional(Schema.String),
});
export type OrchestratorPaneDto = typeof OrchestratorPaneSchema.Type;
