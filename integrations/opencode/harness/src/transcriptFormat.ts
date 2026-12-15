/** opencode's sessions as its CLI lists and exports them, read for display. Pure. */
import type { TranscriptDto, TranscriptEntryDto, TranscriptSummaryDto } from "@corvi/contracts/transcripts";

import { asRecord, asString, at, isoTime, json, parseLine, shorten, textOf } from "@corvi/agents/transcripts";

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

/** One session from `opencode session list --format json`. */
export type OpencodeListedSession = {
  readonly id: string;
  /** The directory it ran in, when the list says. */
  readonly directory?: string;
  readonly title?: string;
  /** When it last changed, as an ISO time, when the list says. */
  readonly updatedAt?: string;
};

/** `opencode session list --format json`: `{ id, title, updated, created, projectId, directory }` per
 * session, times in epoch milliseconds (checked against opencode 2.4.5). It lists the whole project's
 * sessions, whichever of its directories it is asked in. Read leniently: an item without an id is
 * skipped, and any other field may be missing. */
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
    const directory = asString(record.directory);
    const title = asString(record.title);
    const updated = isoTime(record.updated);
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
