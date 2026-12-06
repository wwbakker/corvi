/** Agent transcripts: where a harness keeps the sessions an agent ran, and what one of them says.
 *
 * The harness knowledge is data and pure functions here — pi's session directory naming, its
 * JSONL entries, opencode's export, Claude Code's project directories and JSONL — so it is tested
 * without a filesystem. The `AgentTranscripts`
 * port copies and reads them; its file-system half is `@corvi/agents/node`. A copy is the raw
 * file, untouched: the rendering below is for reading, the copy is what a later review uses.
 */
import { Context, Schema, type Effect } from "effect";

import { trimTrailingSeparators, type AbsolutePath } from "@corvi/contracts/paths";
import type {
  HarnessSessionDto,
  TranscriptDto,
  TranscriptEntryDto,
  TranscriptHarness,
  TranscriptSummaryDto,
} from "@corvi/contracts/transcripts";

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

/** pi's directory for the sessions of one working directory: the leading separator dropped, `/`,
 * `\` and `:` turned into `-`, wrapped in `--` (docs/session-format.md of pi). */
export const piSessionDirectoryName = (cwd: string): string =>
  `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;

/** The prefix every session directory of `dir` and of anything below it starts with. A prefix
 * alone also matches `dir-more`; the session's own header decides. */
export const piSessionDirectoryPrefix = (dir: string): string => piSessionDirectoryName(dir).slice(0, -2);

/** Whether `path` is `dir` or inside it, by path components. */
export const isWithin = (dir: string, path: string): boolean => {
  const base = trimTrailingSeparators(dir);
  return path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}\\`);
};

/** `path` relative to `dir`, `/`-separated; empty for `dir` itself. */
export const relativeWithin = (dir: string, path: string): string =>
  path === dir ? "" : path.slice(trimTrailingSeparators(dir).length + 1).replaceAll("\\", "/");

type PiSessionHeader = {
  readonly id: string;
  readonly cwd: string;
  readonly timestamp?: string;
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const asString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

const parseLine = (line: string): Record<string, unknown> | undefined => {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return undefined;
  }
};

/** A pi session file's first line, when it is a session header with a working directory. */
export const parsePiHeader = (firstLine: string): PiSessionHeader | undefined => {
  const entry = parseLine(firstLine);
  if (entry?.type !== "session") return undefined;
  const id = asString(entry.id);
  const cwd = asString(entry.cwd);
  if (!id || !cwd) return undefined;
  const timestamp = asString(entry.timestamp);
  return { id, cwd, ...(timestamp ? { timestamp } : {}) };
};

const shorten = (text: string): string =>
  text.length > OUTPUT_LIMIT
    ? `${text.slice(0, OUTPUT_LIMIT)}\n… (${text.length - OUTPUT_LIMIT} more characters in the copy)`
    : text;

/** The text of a content value: a string, or text blocks joined; images say so. */
const textOf = (content: unknown): string => {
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

const json = (value: unknown): string => {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return String(value);
  }
};

const at = (timestamp: unknown): { at?: string } => {
  if (typeof timestamp === "string") return { at: timestamp };
  if (typeof timestamp === "number" && Number.isFinite(timestamp)) {
    const date = new Date(timestamp);
    // A number outside the dates JavaScript can hold has no time to show.
    return Number.isNaN(date.getTime()) ? {} : { at: date.toISOString() };
  }
  return {};
};

/** A time as an ISO string in UTC, so times compare as text; undefined when it is not a time. */
const isoTime = (timestamp: unknown): string | undefined => {
  const value = at(timestamp).at;
  if (value === undefined) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

/** One pi message as entries. */
const piMessageEntries = (message: Record<string, unknown>, when: { at?: string }): TranscriptEntryDto[] => {
  switch (message.role) {
    case "user": {
      const text = textOf(message.content);
      return text ? [{ _tag: "Message", role: "user", text, ...when }] : [];
    }
    case "assistant": {
      const entries: TranscriptEntryDto[] = [];
      for (const block of Array.isArray(message.content) ? message.content : []) {
        const part = asRecord(block);
        if (part?.type === "text" && asString(part.text))
          entries.push({ _tag: "Message", role: "assistant", text: String(part.text), ...when });
        else if (part?.type === "thinking" && asString(part.thinking))
          entries.push({ _tag: "Thinking", text: String(part.thinking), ...when });
        else if (part?.type === "toolCall")
          entries.push({
            _tag: "ToolCall",
            name: asString(part.name) ?? "tool",
            input: json(part.arguments),
            ...when,
          });
      }
      const error = asString(message.errorMessage);
      if (error) entries.push({ _tag: "Note", text: `error: ${error}`, ...when });
      return entries;
    }
    case "toolResult":
      return [
        {
          _tag: "ToolResult",
          name: asString(message.toolName) ?? "tool",
          output: shorten(textOf(message.content)),
          error: message.isError === true,
          ...when,
        },
      ];
    case "system": {
      // The opening system message is the harness's own prompt, the same in every session.
      const text = textOf(message.content);
      return text ? [{ _tag: "Message", role: "system", text, ...when }] : [];
    }
    case "bashExecution":
      return [
        { _tag: "ToolCall", name: "shell", input: asString(message.command) ?? "", ...when },
        {
          _tag: "ToolResult",
          name: "shell",
          output: shorten(asString(message.output) ?? ""),
          error: false,
          ...when,
        },
      ];
    case "custom": {
      const text = textOf(message.content);
      return text && message.display !== false ? [{ _tag: "Note", text, ...when }] : [];
    }
    case "branchSummary":
    case "compactionSummary": {
      const summary = asString(message.summary);
      return summary ? [{ _tag: "Note", text: summary, ...when }] : [];
    }
    default:
      return [];
  }
};

/** A pi session file (JSONL), read for display. Entries are in file order; a line that does not
 * parse is skipped rather than failing the whole conversation. */
export const parsePiSession = (
  text: string,
  meta: { readonly id: string; readonly where: string },
): TranscriptDto => {
  const lines = text.split("\n").filter((line) => line.trim());
  const header = lines[0] ? parsePiHeader(lines[0]) : undefined;
  const entries: TranscriptEntryDto[] = [];
  let title: string | undefined;
  let firstUser: string | undefined;
  for (const line of lines.slice(header ? 1 : 0)) {
    const entry = parseLine(line);
    if (!entry) continue;
    const when = at(entry.timestamp);
    switch (entry.type) {
      case "session_info":
        title = asString(entry.name) ?? title;
        break;
      case "model_change":
        entries.push({
          _tag: "Note",
          text: `model: ${asString(entry.provider) ?? "?"}/${asString(entry.modelId) ?? "?"}`,
          ...when,
        });
        break;
      case "compaction": {
        const summary = asString(entry.summary);
        if (summary) entries.push({ _tag: "Note", text: `compacted:\n${summary}`, ...when });
        break;
      }
      case "message": {
        const message = asRecord(entry.message);
        if (!message) break;
        const produced = piMessageEntries(message, when);
        if (!firstUser && message.role === "user")
          firstUser = produced.find((one) => one._tag === "Message")?.text;
        entries.push(...produced);
        break;
      }
    }
  }
  const summaryTitle = title ?? (firstUser ? firstUser.split("\n")[0]?.slice(0, 100) : undefined);
  const summary: TranscriptSummaryDto = {
    id: meta.id,
    harness: "pi",
    sessionId: header?.id ?? meta.id,
    cwd: header?.cwd ?? "",
    where: meta.where,
    ...(summaryTitle ? { title: summaryTitle } : {}),
    ...(header?.timestamp ? { startedAt: header.timestamp } : {}),
    entries: entries.length,
  };
  return { summary, entries };
};

/** An opencode session export (`opencode session export <id>`), read for display. The export's
 * parts vary by opencode version, so anything not recognised is a note rather than an error. */
export const parseOpencodeExport = (
  text: string,
  meta: { readonly id: string; readonly where: string },
): TranscriptDto => {
  const parsed = parseLine(text.trim()) ?? {};
  const info = asRecord(parsed.info) ?? {};
  const location = asRecord(info.location) ?? {};
  const time = asRecord(info.time) ?? {};
  const entries: TranscriptEntryDto[] = [];
  for (const raw of Array.isArray(parsed.messages) ? parsed.messages : []) {
    const message = asRecord(raw);
    if (!message) continue;
    const when = at(asRecord(message.time)?.created);
    const role = asString(message.type) ?? asString(message.role);
    if (role === "user") {
      const text = asString(message.text) ?? textOf(message.content);
      if (text) entries.push({ _tag: "Message", role: "user", text, ...when });
      continue;
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      const part = asRecord(block);
      if (!part) continue;
      const kind = asString(part.type);
      if (kind === "text" && asString(part.text))
        entries.push({ _tag: "Message", role: "assistant", text: String(part.text), ...when });
      else if ((kind === "reasoning" || kind === "thinking") && asString(part.text ?? part.thinking))
        entries.push({ _tag: "Thinking", text: String(part.text ?? part.thinking), ...when });
      else if (kind === "tool" || kind === "tool-call" || kind === "toolCall") {
        const state = asRecord(part.state) ?? {};
        const name = asString(part.tool) ?? asString(part.name) ?? "tool";
        entries.push({
          _tag: "ToolCall",
          name,
          input: json(state.input ?? part.input ?? part.arguments),
          ...when,
        });
        const output = state.output ?? part.output;
        if (output !== undefined)
          entries.push({
            _tag: "ToolResult",
            name,
            output: shorten(typeof output === "string" ? output : json(output)),
            error: state.status === "error",
            ...when,
          });
      } else if (kind) entries.push({ _tag: "Note", text: `${kind}: ${shorten(json(part))}`, ...when });
    }
  }
  const created = at(time.created);
  const title = asString(info.title);
  const summary: TranscriptSummaryDto = {
    id: meta.id,
    harness: "opencode",
    sessionId: asString(info.id) ?? meta.id,
    cwd: asString(location.directory) ?? asString(info.directory) ?? "",
    where: meta.where,
    ...(title ? { title } : {}),
    ...(created.at ? { startedAt: created.at } : {}),
    entries: entries.length,
  };
  return { summary, entries };
};

/** Claude Code's directory for the sessions of one working directory, under its `projects/`:
 * every character that is not a letter or a digit turned into `-`. A name longer than
 * `CLAUDE_PROJECT_NAME_LIMIT` is cut there and given a hash suffix by Claude Code. */
export const claudeProjectDirectoryName = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, "-");

/** Where Claude Code cuts a project directory's name (before its hash suffix). */
export const CLAUDE_PROJECT_NAME_LIMIT = 200;

/** What every project directory of `dir` and of anything below it starts with — cut where Claude
 * Code cuts a long name, so a truncated directory still matches. A prefix alone also matches
 * `dir-more`; the session's recorded working directory decides. */
export const claudeProjectDirectoryPrefix = (dir: string): string =>
  claudeProjectDirectoryName(dir).slice(0, CLAUDE_PROJECT_NAME_LIMIT);

/** Where a Claude Code session ran: the first entry that records a working directory (the file
 * opens with bookkeeping entries that do not). */
export const claudeSessionCwd = (text: string): string | undefined => {
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const cwd = asString(parseLine(line)?.cwd);
    if (cwd) return cwd;
  }
  return undefined;
};

/** A Claude Code session file (JSONL), read for display. Only the conversation is rendered — the
 * user's and the assistant's messages, thinking, tool calls and their results — and the rest of
 * the file (requests, snapshots, titles, modes) is bookkeeping. A subagent's side chain and the
 * harness's own meta messages are left out; a line that does not parse is skipped. */
export const parseClaudeSession = (
  text: string,
  meta: { readonly id: string; readonly where: string },
): TranscriptDto => {
  const entries: TranscriptEntryDto[] = [];
  const toolNames = new Map<string, string>();
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let startedAt: string | undefined;
  let title: string | undefined;
  let firstUser: string | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const entry = parseLine(line);
    if (!entry) continue;
    sessionId ??= asString(entry.sessionId);
    cwd ??= asString(entry.cwd);
    const when = at(entry.timestamp);
    if (when.at !== undefined && (entry.type === "user" || entry.type === "assistant")) startedAt ??= when.at;
    switch (entry.type) {
      case "custom-title":
        title = asString(entry.customTitle) ?? title;
        break;
      case "ai-title":
        title = asString(entry.aiTitle) ?? title;
        break;
      case "summary": {
        const summary = asString(entry.summary);
        if (summary) entries.push({ _tag: "Note", text: summary, ...when });
        break;
      }
      case "system":
        if (entry.subtype === "compact_boundary") entries.push({ _tag: "Note", text: "compacted", ...when });
        break;
      case "user":
      case "assistant": {
        if (entry.isSidechain === true || entry.isMeta === true) break;
        const message = asRecord(entry.message);
        if (!message) break;
        const content = message.content;
        if (typeof content === "string") {
          if (content.trim()) {
            entries.push({ _tag: "Message", role: entry.type, text: content, ...when });
            if (entry.type === "user") firstUser ??= content;
          }
          break;
        }
        for (const block of Array.isArray(content) ? content : []) {
          const part = asRecord(block);
          if (part?.type === "text" && asString(part.text)) {
            const text = String(part.text);
            entries.push({ _tag: "Message", role: entry.type, text, ...when });
            if (entry.type === "user") firstUser ??= text;
          } else if (part?.type === "thinking" && asString(part.thinking)) {
            entries.push({ _tag: "Thinking", text: String(part.thinking), ...when });
          } else if (part?.type === "tool_use") {
            const name = asString(part.name) ?? "tool";
            const id = asString(part.id);
            if (id) toolNames.set(id, name);
            entries.push({ _tag: "ToolCall", name, input: json(part.input), ...when });
          } else if (part?.type === "tool_result") {
            const id = asString(part.tool_use_id);
            entries.push({
              _tag: "ToolResult",
              name: (id === undefined ? undefined : toolNames.get(id)) ?? "tool",
              output: shorten(textOf(part.content)),
              error: part.is_error === true,
              ...when,
            });
          }
        }
        break;
      }
    }
  }
  const summaryTitle = title ?? (firstUser ? firstUser.split("\n")[0]?.slice(0, 100) : undefined);
  const summary: TranscriptSummaryDto = {
    id: meta.id,
    harness: "claude",
    sessionId: sessionId ?? meta.id,
    cwd: cwd ?? "",
    where: meta.where,
    ...(summaryTitle ? { title: summaryTitle } : {}),
    ...(startedAt ? { startedAt } : {}),
    entries: entries.length,
  };
  return { summary, entries };
};

/** Which harness a copy belongs to, by the directory the collection files it under. */
export const harnessOfCopy = (id: string): TranscriptHarness | undefined => {
  const first = id.split("/")[0];
  return first === "pi" || first === "opencode" || first === "claude" ? first : undefined;
};

/** Where a copy's session ran, relative to the change: the directories between the harness's
 * folder and the file. */
export const whereOfCopy = (id: string): string => id.split("/").slice(1, -1).join("/");

/** One session from `opencode session list --format json`. */
export type OpencodeListedSession = {
  readonly id: string;
  /** The directory it ran in, when the list says. */
  readonly directory?: string;
  readonly title?: string;
  /** When it last changed, as an ISO time, when the list says. */
  readonly updatedAt?: string;
};

/** `opencode session list --format json`, read leniently: an item without an id is skipped, and
 * the fields vary by opencode version (`updated` or `time.updated`, in milliseconds or ISO). */
export const parseOpencodeSessionList = (text: string): readonly OpencodeListedSession[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item: unknown): OpencodeListedSession[] => {
    const record = asRecord(item);
    const id = asString(record?.id);
    if (!record || !id) return [];
    const directory = asString(record.directory) ?? asString(asRecord(record.location)?.directory);
    const title = asString(record.title);
    const updated = isoTime(record.updated ?? asRecord(record.time)?.updated);
    return [
      {
        id,
        ...(directory ? { directory } : {}),
        ...(title ? { title } : {}),
        ...(updated ? { updatedAt: updated } : {}),
      },
    ];
  });
};
