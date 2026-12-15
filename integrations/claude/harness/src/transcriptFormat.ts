/** Claude Code's session files: its project directories and JSONL, read for display. Pure. */
import type { TranscriptDto, TranscriptEntryDto, TranscriptSummaryDto } from "@corvi/contracts/transcripts";

import { asRecord, asString, at, json, parseLine, shorten, textOf } from "@corvi/agents/transcripts";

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
