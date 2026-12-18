/** pi's session files: where pi keeps the sessions of a directory, and what one says. Pure. */
import type { TranscriptDto, TranscriptEntryDto, TranscriptSummaryDto } from "@corvi/contracts/transcripts";

import { asRecord, asString, at, json, parseLine, shorten, textOf } from "@corvi/agents/transcripts";

/** pi's directory for the sessions of one working directory: the leading separator dropped, `/`,
 * `\` and `:` turned into `-`, wrapped in `--` (docs/session-format.md of pi). */
export const piSessionDirectoryName = (cwd: string): string =>
  `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;

/** The prefix every session directory of `dir` and of anything below it starts with. A prefix
 * alone also matches `dir-more`; the session's own header decides. */
export const piSessionDirectoryPrefix = (dir: string): string => piSessionDirectoryName(dir).slice(0, -2);

type PiSessionHeader = {
  readonly id: string;
  readonly cwd: string;
  readonly timestamp?: string;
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
