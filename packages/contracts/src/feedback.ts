/** The feedback vocabulary on the wire: what the Feedback page lists and edits, and what an
 * agent's `feedback` tool sends.
 *
 * A feedback entry is something that did not work well, or could be better — about a
 * repository, a tool, the process, a harness or Corvi itself; where the fix lies is decided when
 * it is triaged, not when it is written down. Entries belong to a workspace and live on the
 * machine that hosts it, one file per entry. */
import { Schema } from "effect";
import { CheckoutSpecSchema } from "./api/changes.ts";

/** What an entry is: something that went wrong, something that could work better, or a new
 * idea. */
export const FeedbackKind = Schema.Literals(["issue", "improvement", "idea"]);
export type FeedbackKind = typeof FeedbackKind.Type;

/** Where an entry stands: still to look at, dealt with (fixed, or turned into a change), or
 * looked at and set aside. */
export const FeedbackStatus = Schema.Literals(["open", "done", "dismissed"]);
export type FeedbackStatus = typeof FeedbackStatus.Type;

/** Who wrote it down: an agent through its tool, or a person on the page. */
export const FeedbackSource = Schema.Literals(["agent", "user"]);
export type FeedbackSource = typeof FeedbackSource.Type;

/** The context an entry was written in. Filled in by the server where it can be — an agent's
 * session and change say most of it — and editable afterwards. Every field but the workspace is
 * optional: what could not be found out is left out, never guessed. */
export const FeedbackMetadataSchema = Schema.Struct({
  /** The workspace the entry belongs to (its id on the server that stores it). */
  workspace: Schema.String,
  /** The host name of the machine it was written on. */
  machine: Schema.optional(Schema.String),
  /** The change it was written from. */
  changeId: Schema.optional(Schema.String),
  /** The repositories a change made from it touches, each as the change's own checkout spec:
   * where the checkout lives and which branch it uses. Filled from the change it was written
   * from, and editable. */
  repositories: Schema.Array(CheckoutSpecSchema),
  /** The harness profile the agent's pane was started with. */
  harness: Schema.optional(Schema.String),
  /** The agent's own name, as its reporter says it (pi, claude, …). */
  agent: Schema.optional(Schema.String),
  /** The agent session's title. */
  sessionName: Schema.optional(Schema.String),
});
export type FeedbackMetadataDto = typeof FeedbackMetadataSchema.Type;

/** An entry marked for automated pickup: the orchestrator may turn it into a change and start an
 * agent on it. The workflow template is what that change follows, so a mark always names one. */
export const FeedbackPickupSchema = Schema.Struct({
  /** The workflow template the change starts with, by id or key. */
  workflow: Schema.String,
});
export type FeedbackPickupDto = typeof FeedbackPickupSchema.Type;

/** A remark on an entry, by a person on the page or an agent through its tool: why it was held
 * back, what was found looking into it, a reply. Kept in the entry, oldest first. */
export const FeedbackCommentSchema = Schema.Struct({
  id: Schema.String,
  source: FeedbackSource,
  /** The agent's own name, as its reporter says it, when an agent wrote it. */
  agent: Schema.optional(Schema.String),
  text: Schema.String,
  /** The status the entry was given together with this comment, which then says why. */
  status: Schema.optional(FeedbackStatus),
  createdAt: Schema.String,
});
export type FeedbackCommentDto = typeof FeedbackCommentSchema.Type;

/** One entry as stored and as listed. `images` are file names in the entry's own directory. */
export const FeedbackEntrySchema = Schema.Struct({
  id: Schema.String,
  kind: FeedbackKind,
  status: FeedbackStatus,
  source: FeedbackSource,
  /** The short statement: the only thing an entry needs. */
  description: Schema.String,
  /** Markdown: examples, the failing command, error output, snippets. */
  details: Schema.optional(Schema.String),
  tags: Schema.Array(Schema.String),
  images: Schema.Array(Schema.String),
  metadata: FeedbackMetadataSchema,
  /** The change this entry was turned into. */
  convertedTo: Schema.optional(Schema.String),
  /** Set while the entry is marked for automated pickup; kept after the orchestrator turned it
   * into a change, which is how that change is known as one the orchestrator started. */
  pickup: Schema.optional(FeedbackPickupSchema),
  /** The comments on the entry, oldest first. Absent reads as none: entries written before
   * comments, and a remote server that predates them, have no such field. */
  comments: Schema.optional(Schema.Array(FeedbackCommentSchema)),
  /** The entry this one was merged into: its content lives on there, and this one is done. */
  mergedInto: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type FeedbackEntryDto = typeof FeedbackEntrySchema.Type;

export const FeedbackListSchema = Schema.Struct({
  entries: Schema.Array(FeedbackEntrySchema),
});
export type FeedbackListDto = typeof FeedbackListSchema.Type;

/** A pane's identity, as its environment carries it (`CORVI_SESSION_ID`,
 * `CORVI_SESSION_INCARNATION`): how the server finds the harness and the agent's reported name. */
export const FeedbackSessionSchema = Schema.Struct({
  sessionId: Schema.String,
  incarnation: Schema.Number,
});
export type FeedbackSessionDto = typeof FeedbackSessionSchema.Type;

/** A new entry. Only the description is required. `change` names the change it was written from
 * (an agent's always does), which also decides the workspace and, unless `repositories` names
 * them, the repositories; `session` is
 * the agent's pane; `imagePaths` are files on the server's own machine that it copies in — an
 * agent's screenshots. A person's images are uploaded afterwards, one request each. */
export const FeedbackCreateSchema = Schema.Struct({
  description: Schema.String,
  source: Schema.optional(FeedbackSource),
  kind: Schema.optional(FeedbackKind),
  details: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  change: Schema.optional(Schema.String),
  repositories: Schema.optional(Schema.Array(CheckoutSpecSchema)),
  session: Schema.optional(FeedbackSessionSchema),
  imagePaths: Schema.optional(Schema.Array(Schema.String)),
});
export type FeedbackCreateDto = typeof FeedbackCreateSchema.Type;

/** The editable metadata: everything but the workspace, which says where the entry is stored. */
export const FeedbackMetadataPatchSchema = Schema.Struct({
  machine: Schema.optional(Schema.NullOr(Schema.String)),
  changeId: Schema.optional(Schema.NullOr(Schema.String)),
  repositories: Schema.optional(Schema.Array(CheckoutSpecSchema)),
  harness: Schema.optional(Schema.NullOr(Schema.String)),
  agent: Schema.optional(Schema.NullOr(Schema.String)),
  sessionName: Schema.optional(Schema.NullOr(Schema.String)),
});
export type FeedbackMetadataPatchDto = typeof FeedbackMetadataPatchSchema.Type;

/** A new comment. Only the text is required; `session` is the agent's pane, which names the agent. */
export const FeedbackCommentCreateSchema = Schema.Struct({
  text: Schema.String,
  source: Schema.optional(FeedbackSource),
  session: Schema.optional(FeedbackSessionSchema),
});
export type FeedbackCommentCreateDto = typeof FeedbackCommentCreateSchema.Type;

/** An edit: absent leaves a field alone; `null` clears an optional one. */
export const FeedbackUpdateSchema = Schema.Struct({
  description: Schema.optional(Schema.String),
  kind: Schema.optional(FeedbackKind),
  status: Schema.optional(FeedbackStatus),
  /** Why the status changes: kept as a comment that names the new status. Refused without one. */
  note: Schema.optional(FeedbackCommentCreateSchema),
  details: Schema.optional(Schema.NullOr(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
  metadata: Schema.optional(FeedbackMetadataPatchSchema),
  /** Mark the entry for automated pickup, or (`null`) take the mark off. */
  pickup: Schema.optional(Schema.NullOr(FeedbackPickupSchema)),
});
export type FeedbackUpdateDto = typeof FeedbackUpdateSchema.Type;

/** A merge request: the entries to merge into the one addressed, in the order they are taken in. */
export const FeedbackMergeSchema = Schema.Struct({
  sources: Schema.Array(Schema.String),
});
export type FeedbackMergeDto = typeof FeedbackMergeSchema.Type;

/** What a merge answers: the entry merged into, as it is now, and the entries merged into it. */
export const FeedbackMergeResultSchema = Schema.Struct({
  entry: FeedbackEntrySchema,
  merged: Schema.Array(Schema.String),
});
export type FeedbackMergeResultDto = typeof FeedbackMergeResultSchema.Type;

/** What turning an entry into a change asks for: whether to start an agent in the new change on
 * its workflow. An empty body is a plain convert. */
export const FeedbackConvertBodySchema = Schema.Struct({
  startAgent: Schema.optional(Schema.Boolean),
});
export type FeedbackConvertBodyDto = typeof FeedbackConvertBodySchema.Type;

/** What turning an entry into a change answers: the entry as it is now (done, pointing at the
 * change) and the new change's id. */
export const FeedbackConvertResultSchema = Schema.Struct({
  entry: FeedbackEntrySchema,
  changeId: Schema.String,
  /** Why the change has no workflow, when the one it was to start on (the entry's pickup
   * workflow, else the workspace's default) could not be attached. The change exists all the same. */
  workflowProblem: Schema.optional(Schema.String),
  /** Whether an agent was started in the change, when one was asked for. Its window opens once the
   * change's setup scripts have ended. */
  agentStarted: Schema.optional(Schema.Boolean),
  /** Why the agent asked for did not start. The change exists all the same. */
  agentProblem: Schema.optional(Schema.String),
});
export type FeedbackConvertResultDto = typeof FeedbackConvertResultSchema.Type;

/** What a delete answers. */
export const FeedbackDeletedSchema = Schema.Struct({ deleted: Schema.String });
export type FeedbackDeletedDto = typeof FeedbackDeletedSchema.Type;
