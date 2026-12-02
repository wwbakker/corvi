/** App-update and completion readiness wire schemas. */
import { Schema } from "effect";
import { OperationProgressSchema } from "./widgets.ts";

// --- Updating the app itself -----------------------------------------------------------------------

/** One commit the remote has and this checkout has not, as the update dialog lists them. */
export const IncomingCommitSchema = Schema.Struct({
  sha: Schema.String,
  subject: Schema.String,
  /** The forge's page for the commit, when the remote lives at one that can be linked to. */
  url: Schema.optional(Schema.String),
});
export type IncomingCommitDto = typeof IncomingCommitSchema.Type;

/** What the app knows about updating itself: whether it can, what is new, why taking the update
 * is refused right now, and where a running or stopped update got to. */
export const AppUpdateStatusSchema = Schema.Struct({
  /** Whether the app can update itself at all (the installed app, its default branch, tooling). */
  eligible: Schema.Boolean,
  /** Why it cannot, when it cannot. */
  reason: Schema.optional(Schema.String),
  /** When the last check ran. A status read costs no network call; the check has its own cadence. */
  checkedAt: Schema.optional(Schema.String),
  /** How many commits the upstream has that this checkout does not. */
  behind: Schema.Number,
  commits: Schema.mutable(Schema.Array(IncomingCommitSchema)),
  /** The forge's compare page for this update, when the remote lives at one that can be linked to. */
  compareUrl: Schema.optional(Schema.String),
  /** Why the update is refused while one exists (uncommitted work, commits that were never pushed). */
  refusal: Schema.optional(Schema.String),
  /** The running or last update, when one ran; read from its journal. */
  progress: Schema.NullOr(OperationProgressSchema),
  /** An update finished in this running app: the new code lands when the app restarts. False
   * again after the restart, however old the journal it finished is. */
  restartPending: Schema.Boolean,
});
export type AppUpdateStatusDto = typeof AppUpdateStatusSchema.Type;

export const CompletionReasonSchema = Schema.Struct({
  text: Schema.String,
  kind: Schema.Literals(["forceable", "hard"]),
});
export type CompletionReasonDto = typeof CompletionReasonSchema.Type;

/** Whether a change can be completed right now: what blocks it, tagged, and what would merge. */
export const CompletionSchema = Schema.Struct({
  ready: Schema.Boolean,
  reasons: Schema.mutable(Schema.Array(Schema.String)),
  tagged: Schema.mutable(Schema.Array(CompletionReasonSchema)),
  toMerge: Schema.mutable(Schema.Array(Schema.Struct({ repo: Schema.String, number: Schema.Number }))),
});
export type CompletionDto = typeof CompletionSchema.Type;
