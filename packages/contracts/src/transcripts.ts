/** Agent transcripts kept with a change: the sessions an agent ran in the change, copied into
 * `transcripts/` when the change is archived, and their rendering vocabulary. */
import { Schema } from "effect";

/** A harness by its id, as the server's registry names it (`apps/server/src/harnesses/registry.ts`). The wire
 * carries any non-empty id: which harnesses exist, and which of them keep transcripts, is the
 * server's to say, and an id it does not know is refused where it is used. */
export const HarnessId = Schema.String.pipe(Schema.check(Schema.isMinLength(1)));
export type HarnessId = typeof HarnessId.Type;
export const isHarnessId = Schema.is(HarnessId);

export const TranscriptSummarySchema = Schema.Struct({
  /** Where the copy is, relative to the change's `transcripts/` directory. */
  id: Schema.String,
  harness: HarnessId,
  sessionId: Schema.String,
  /** The directory the agent ran in, as it was then. */
  cwd: Schema.String,
  /** That directory relative to the change's: empty for the change's own terminal. */
  where: Schema.String,
  title: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.String),
  /** How many entries the conversation has. */
  entries: Schema.Number,
});
export type TranscriptSummaryDto = typeof TranscriptSummarySchema.Type;

/** One step of a conversation, harness-neutral. Long tool output is shortened for reading; the
 * copied file stays whole. */
export const TranscriptEntrySchema = Schema.Union([
  Schema.TaggedStruct("Message", {
    role: Schema.Literals(["user", "assistant", "system"]),
    text: Schema.String,
    at: Schema.optional(Schema.String),
  }),
  Schema.TaggedStruct("Thinking", { text: Schema.String, at: Schema.optional(Schema.String) }),
  Schema.TaggedStruct("ToolCall", {
    name: Schema.String,
    input: Schema.String,
    at: Schema.optional(Schema.String),
  }),
  Schema.TaggedStruct("ToolResult", {
    name: Schema.String,
    output: Schema.String,
    error: Schema.Boolean,
    at: Schema.optional(Schema.String),
  }),
  /** Everything else worth a line: a model switch, a compaction summary, a shell command. */
  Schema.TaggedStruct("Note", { text: Schema.String, at: Schema.optional(Schema.String) }),
]);
export type TranscriptEntryDto = typeof TranscriptEntrySchema.Type;

export const TranscriptSchema = Schema.Struct({
  summary: TranscriptSummarySchema,
  entries: Schema.Array(TranscriptEntrySchema),
});
export type TranscriptDto = typeof TranscriptSchema.Type;

export const TranscriptListSchema = Schema.Array(TranscriptSummarySchema);

/** A session an agent ran in a change that its harness can still resume, read from the harness's
 * own store (not a copy): what the new-terminal dialog offers to resume. */
export const HarnessSessionSchema = Schema.Struct({
  harness: HarnessId,
  /** The id the harness resumes it by. */
  sessionId: Schema.String,
  /** The directory the agent ran in, which is where it is resumed. */
  cwd: Schema.String,
  /** That directory relative to the change's: empty for the change root. */
  where: Schema.String,
  title: Schema.optional(Schema.String),
  /** When the session last changed, as an ISO time. */
  updatedAt: Schema.String,
});
export type HarnessSessionDto = typeof HarnessSessionSchema.Type;

export const HarnessSessionListSchema = Schema.Array(HarnessSessionSchema);
