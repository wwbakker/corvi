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
  /** While a `working` change's agents have all stopped but it still holds its slot (the
   * `orchestratorCooldownSeconds` setting): when the slot frees, unless one starts again. */
  coolingUntil: Schema.optional(Schema.String),
});
export type OrchestratedChangeDto = typeof OrchestratedChangeSchema.Type;

/** A change of the workspace the orchestrator did not start (you started its agent yourself)
 * whose agent is working: it holds a working slot like one of the orchestrator's own. */
export const OtherWorkingChangeSchema = Schema.Struct({
  changeId: Schema.String,
  title: Schema.String,
  /** While its agents have all stopped but it still holds its slot: when the slot frees. */
  coolingUntil: Schema.optional(Schema.String),
});
export type OtherWorkingChangeDto = typeof OtherWorkingChangeSchema.Type;

/** The orchestrator's view of its workspace. `revision` names this exact answer: `await` given it
 * answers as soon as the answer would differ, so nothing that happened in between is missed. */
export const OrchestratorStatusSchema = Schema.Struct({
  workspace: Schema.String,
  /** How many changes may be working at once (the `orchestratorMaxActive` setting). */
  maxActive: Schema.Number,
  /** How many are: the changes in `working` and every one in `others`, cooling down included. */
  active: Schema.Number,
  /** How many of its changes may be open at once, working or waiting (the `orchestratorMaxOpen`
   * setting); absent means no limit. */
  maxOpen: Schema.optional(Schema.Number),
  /** How many are: every change in `changes`. */
  open: Schema.Number,
  /** How long a change keeps its slot after its agents stop working, in seconds (the
   * `orchestratorCooldownSeconds` setting). */
  cooldownSeconds: Schema.Number,
  /** How many more may be started now, under both caps; never below zero. */
  freeSlots: Schema.Number,
  /** The entries waiting to be picked up, oldest first. */
  queue: Schema.Array(FeedbackEntrySchema),
  /** The changes the orchestrator started and that are not done, oldest first. */
  changes: Schema.Array(OrchestratedChangeSchema),
  /** The workspace's changes it did not start whose agents are working, each holding a slot. */
  others: Schema.Array(OtherWorkingChangeSchema),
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

/** The orchestrator's settings as one workspace has them: what the workspace sets itself (absent:
 * inherited from the global level), and what is in effect. Edited from the Orchestrator tab; the
 * same keys are on the settings page (`orchestratorMaxActive`, `orchestratorMaxOpen`,
 * `orchestratorCooldownSeconds`, `orchestratorHarnessProfile`). */
export const OrchestratorSettingsValuesSchema = Schema.Struct({
  maxActive: Schema.optional(Schema.Number),
  maxOpen: Schema.optional(Schema.Number),
  cooldownSeconds: Schema.optional(Schema.Number),
  harnessProfile: Schema.optional(Schema.String),
});
export type OrchestratorSettingsValuesDto = typeof OrchestratorSettingsValuesSchema.Type;

export const OrchestratorSettingsSchema = Schema.Struct({
  workspace: Schema.String,
  /** What the workspace sets itself. */
  own: OrchestratorSettingsValuesSchema,
  /** What is in effect: `maxOpen` absent means no limit, and `harnessProfile` is the key the next
   * Start runs, the default user harness profile's when nothing names one. */
  effective: Schema.Struct({
    maxActive: Schema.Number,
    maxOpen: Schema.optional(Schema.Number),
    cooldownSeconds: Schema.Number,
    harnessProfile: Schema.String,
  }),
});
export type OrchestratorSettingsDto = typeof OrchestratorSettingsSchema.Type;

/** A change to the workspace's own orchestrator settings: a value sets it, `null` takes the
 * workspace's own value away so the global one applies, and an absent key is left as it is. */
export const OrchestratorSettingsPatchSchema = Schema.Struct({
  maxActive: Schema.optional(Schema.NullOr(Schema.Number)),
  maxOpen: Schema.optional(Schema.NullOr(Schema.Number)),
  cooldownSeconds: Schema.optional(Schema.NullOr(Schema.Number)),
  harnessProfile: Schema.optional(Schema.NullOr(Schema.String)),
});
export type OrchestratorSettingsPatchDto = typeof OrchestratorSettingsPatchSchema.Type;
