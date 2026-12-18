/** Agent transcripts: the port that copies and reads the sessions an agent ran, and the pieces
 * every harness's reader shares.
 *
 * What one harness's store and files look like belongs to its implementation
 * (`@corvi/agents/harnesses`, `TranscriptStore`), as pure functions tested without a filesystem.
 * The `AgentTranscripts` port's file-system half is `@corvi/agents/node`'s `transcriptsLayer`, which
 * asks every store. A copy is the raw file, untouched: the rendering is for reading, the copy is
 * what a later review uses.
 */
import { Context, Schema, type Effect } from "effect";

import { trimTrailingSeparators, type AbsolutePath } from "@corvi/contracts/paths";
import type { HarnessSessionDto, TranscriptDto, TranscriptSummaryDto } from "@corvi/contracts/transcripts";

/** Whether a path is a directory or inside it; the server checks a resumed session's directory with it. */
export { isWithin } from "./paths.ts";

export class TranscriptError extends Schema.TaggedError<TranscriptError>()("TranscriptError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

export class TranscriptNotFound extends Schema.TaggedError<TranscriptNotFound>()("TranscriptNotFound", {
  id: Schema.String,
  message: Schema.String,
}) {}

/** What a collection copied: how many sessions, and per harness why it found nothing when it
 * could not look (not installed, unreadable) — a harness with no sessions says nothing. */
export type CollectedTranscripts = {
  readonly copied: number;
  readonly notes: readonly string[];
};

export interface AgentTranscriptsInterface {
  /** Copy every session an agent ran in `from` or below it into `to`, replacing earlier copies of
   * the same sessions. A session belongs to `from` by the directory it says it ran in, never by
   * its file's name alone. The harnesses' own stores are only read. */
  readonly collect: (input: {
    readonly from: AbsolutePath;
    readonly to: AbsolutePath;
  }) => Effect.Effect<CollectedTranscripts, TranscriptError>;
  /** The copies kept in `dir` (a change's `transcripts/`), newest first. A directory that is not
   * there holds none. */
  readonly list: (dir: AbsolutePath) => Effect.Effect<readonly TranscriptSummaryDto[], TranscriptError>;
  /** The sessions an agent ran in `from` or below it that their harness can resume, read from the
   * harnesses' own stores, newest change first. A session that ran in one of `exclude` (or below
   * it) is left out. A harness that cannot be asked contributes nothing rather than failing the
   * others. The stores are only read. */
  readonly sessions: (input: {
    readonly from: AbsolutePath;
    readonly exclude: readonly AbsolutePath[];
  }) => Effect.Effect<readonly HarnessSessionDto[], TranscriptError>;
  /** One copy, read for display. */
  readonly read: (
    dir: AbsolutePath,
    id: string,
  ) => Effect.Effect<TranscriptDto, TranscriptError | TranscriptNotFound>;
}

export class AgentTranscripts extends Context.Service<AgentTranscripts, AgentTranscriptsInterface>()(
  "corvi/AgentTranscripts",
) {}

/** The directory a change keeps its copies in. */
export const TRANSCRIPTS_DIRECTORY = "transcripts";

/** Tool output longer than this is shortened for reading; the copy keeps all of it. */
const OUTPUT_LIMIT = 20_000;

/** `path` relative to `dir`, `/`-separated; empty for `dir` itself. */
export const relativeWithin = (dir: string, path: string): string =>
  path === dir ? "" : path.slice(trimTrailingSeparators(dir).length + 1).replaceAll("\\", "/");

export const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export const parseLine = (line: string): Record<string, unknown> | undefined => {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return undefined;
  }
};

export const shorten = (text: string): string =>
  text.length > OUTPUT_LIMIT
    ? `${text.slice(0, OUTPUT_LIMIT)}\n… (${text.length - OUTPUT_LIMIT} more characters in the copy)`
    : text;

/** The text of a content value: a string, or text blocks joined; images say so. */
export const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      const part = asRecord(block);
      if (part?.type === "text") return asString(part.text) ?? "";
      if (part?.type === "image") return "[image]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
};

export const json = (value: unknown): string => {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return String(value);
  }
};

export const at = (timestamp: unknown): { at?: string } => {
  if (typeof timestamp === "string") return { at: timestamp };
  if (typeof timestamp === "number" && Number.isFinite(timestamp)) {
    const date = new Date(timestamp);
    // A number outside the dates JavaScript can hold has no time to show.
    return Number.isNaN(date.getTime()) ? {} : { at: date.toISOString() };
  }
  return {};
};

/** A time as an ISO string in UTC, so times compare as text; undefined when it is not a time. */
export const isoTime = (timestamp: unknown): string | undefined => {
  const value = at(timestamp).at;
  if (value === undefined) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

/** Which harness a copy belongs to, by the directory the collection files it under: its id. */
export const harnessOfCopy = (id: string): string | undefined => {
  const first = id.split("/")[0];
  return first === undefined || first === "" ? undefined : first;
};

/** Where a copy's session ran, relative to the change: the directories between the harness's
 * folder and the file. */
export const whereOfCopy = (id: string): string => id.split("/").slice(1, -1).join("/");
