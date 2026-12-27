/** Change mutation request bodies and write response wire schemas. */
import { Schema } from "effect";
import { WINDOW_TITLE_MAX } from "../terminal.ts";
import { ApplyShelfResultSchema } from "../shelves.ts";
import {
  ChangeStateSchema,
  ChangeWireSchema,
  CheckoutSpecSchema,
  ProvisionResultSchema,
  RefreshOutcomeSchema,
} from "./changes.ts";

// --- Request bodies and the write responses -------------------------------------------------------

/** The creation input the wizard sends: the draft, plus the plan document it collected. The core
 * re-validates every invariant before writing, so the schema here is the shape, not the rules. */
export const CreateChangeBodySchema = Schema.Struct({
  /** Absent: made from the title, as the wizard proposes one. */
  id: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  checkouts: Schema.optional(Schema.mutable(Schema.Array(CheckoutSpecSchema))),
  workspace: Schema.optional(Schema.String),
  /** The project it belongs to: one of the workspace's, not archived. */
  project: Schema.optional(Schema.String),
  state: Schema.optional(ChangeStateSchema),
  extensions: Schema.optional(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown))),
  /** The harness profile this change's shell panes start, and the one new subagents fall back
   * to. */
  userHarnessProfile: Schema.optional(Schema.String),
  subagentHarnessProfile: Schema.optional(Schema.String),
  plan: Schema.optional(Schema.String),
  /** The workflow template the change starts with, by id or key; the empty string is none.
   * Absent means the workspace's `defaultWorkflow`. */
  workflow: Schema.optional(Schema.String),
  /** Start an agent in the new change on its workflow, once the change is set up. One that cannot
   * start (no workflow attached, no harness) is a failed `agent` provision entry, not a refusal. */
  startAgent: Schema.optional(Schema.Boolean),
  /** The terminal session it is made from (`CORVI_SESSION_ID`): a change made by the agent a schedule
   * started belongs to that run. */
  session: Schema.optional(Schema.String),
});
export type CreateChangeBodyDto = typeof CreateChangeBodySchema.Type;

/** The repository list of a change, edited as a whole: the dialog sends the specs it wants. */
export const ReposBodySchema = Schema.Struct({
  checkouts: Schema.mutable(Schema.Array(CheckoutSpecSchema)),
  force: Schema.optional(Schema.Boolean),
});
export type ReposBodyDto = typeof ReposBodySchema.Type;

/** `force` on a completion, cancel or repository removal: ask once, repeat with force. */
export const ForceBodySchema = Schema.Struct({ force: Schema.optional(Schema.Boolean) });
export type ForceBodyDto = typeof ForceBodySchema.Type;

/** The window actions the terminal bar offers. `select`/`split`/`close`/`close-pane`/`focus-pane`/`rename`
 * name the window by its id and, where it matters, the pane session; `move` is the one positional
 * action, because a dragged tab is a position. */
export const WindowActionBodySchema = Schema.Struct({
  action: Schema.Literals(["new", "select", "move", "split", "close", "close-pane", "focus-pane", "rename"]),
  from: Schema.optional(Schema.Number),
  to: Schema.optional(Schema.Number),
  direction: Schema.optional(Schema.Literals(["right", "down"])),
  window: Schema.optional(Schema.String),
  pane: Schema.optional(Schema.String),
  /** Where a new shell starts: an absolute directory, or `change` for the change root. Absent
   * keeps the old "where the active shell is now" behavior. */
  directory: Schema.optional(Schema.String),
  /** A window's new name. Required for `rename`; an empty string clears the name back to the
   * default. */
  title: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(WINDOW_TITLE_MAX)))),
});
export type WindowActionBodyDto = typeof WindowActionBodySchema.Type;

/** A change with what its checkout run reported: the create and repository-edit
 * responses all answer in this one shape. */
export const ProvisionedChangeSchema = Schema.Struct({
  change: ChangeWireSchema,
  provision: Schema.mutable(Schema.Array(ProvisionResultSchema)),
  refresh: Schema.mutable(Schema.Array(RefreshOutcomeSchema)),
  // Where the change lives on disk: its workspace's changes root joined with its id. Optional
  // because only creation produces it; a repository edit answers in the same shape without one.
  changeDir: Schema.optional(Schema.String),
  // What a repository edit's removals said, such as a repointed agent extension. Optional:
  // creation has none to say, and a server from before it sends none.
  notes: Schema.optional(Schema.Array(Schema.String)),
});
export type ProvisionedChangeDto = typeof ProvisionedChangeSchema.Type;

/** A reopened change's answer: the record back in its phase, what its checkouts reported, and
 * what applying each repository's cancel shelf did. */
export const ReopenedResponseSchema = Schema.Struct({
  change: ChangeWireSchema,
  provision: Schema.mutable(Schema.Array(ProvisionResultSchema)),
  refresh: Schema.mutable(Schema.Array(RefreshOutcomeSchema)),
  restored: Schema.Array(Schema.Struct({ repository: Schema.String, outcome: ApplyShelfResultSchema })),
});
export type ReopenedResponseDto = typeof ReopenedResponseSchema.Type;

/** A completed change's answer: the record and the notes its steps left. */

export const CompletedResponseSchema = Schema.Struct({
  change: ChangeWireSchema,
  notes: Schema.mutable(Schema.Array(Schema.String)),
});
export type CompletedResponseDto = typeof CompletedResponseSchema.Type;

/** A cancelled change's answer: the record, the notes its steps left (optional: a server from
 * before them sends none), and the loose ends still open. */
export const CancelledResponseSchema = Schema.Struct({
  change: ChangeWireSchema,
  notes: Schema.optional(Schema.Array(Schema.String)),
  loose: Schema.mutable(Schema.Array(Schema.String)),
});
export type CancelledResponseDto = typeof CancelledResponseSchema.Type;
