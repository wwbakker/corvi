/** The event log on disk: `stateDir()/events/<day>.jsonl`, one JSON line per event.
 *
 * Days are UTC, as the events' times are. A file is only ever appended to, so several servers that
 * share the state directory can write the same one, and a position in it stays what it is: a page's
 * cursor is a day and a line. Days older than `KEEP_DAYS` are removed whole. */
import { appendFile, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Option, Schema } from "effect";

import { isNotFound } from "@corvi/changes/node";
import { stateDir } from "@corvi/configuration/node";
import { LoggedEventSchema, type EventLogPageDto, type LoggedEventDto } from "@corvi/contracts/event-log";

export const KEEP_DAYS = 30;

export const eventsDirectory = (): string => join(stateDir(), "events");

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(LoggedEventSchema));

/** Add one event to the file of the day it is recorded on. Readable by the user only: an event can
 * quote what an agent said. */
export const appendEvent = async (
  directory: string,
  event: LoggedEventDto,
  now: Date = new Date(),
): Promise<void> => {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await appendFile(join(directory, `${dayOf(now)}.jsonl`), `${JSON.stringify(event)}\n`, { mode: 0o600 });
};

/** The days that have a file, newest first. */
export const eventDays = async (directory: string): Promise<readonly string[]> => {
  const names = await readdir(directory).catch((error: unknown) => {
    if (isNotFound(error)) return [];
    throw error;
  });
  return names
    .flatMap((name) => DAY_FILE.exec(name)?.[1] ?? [])
    .sort()
    .reverse();
};

type Line = { readonly line: number; readonly event: LoggedEventDto };

/** One day's events, oldest first. A line that does not read (cut off, or a kind a newer Corvi
 * writes) is skipped, and so is an event two servers both recorded. */
const readDay = async (directory: string, day: string): Promise<readonly Line[]> => {
  const text = await readFile(join(directory, `${day}.jsonl`), "utf8").catch((error: unknown) => {
    // Removed by another server since it was listed.
    if (isNotFound(error)) return "";
    throw error;
  });
  const seen = new Set<string>();
  return text.split("\n").flatMap((raw, line): Line[] => {
    if (raw === "") return [];
    const event = Option.getOrUndefined(decodeLine(raw));
    if (event === undefined || seen.has(event.id)) return [];
    seen.add(event.id);
    return [{ line, event }];
  });
};

export type EventLogQuery = {
  readonly matches: (event: LoggedEventDto) => boolean;
  /** An earlier page's `older`. */
  readonly before?: EventCursor;
  /** Only what happened later than this ISO time. */
  readonly after?: string;
  readonly limit: number;
};

/** Everything before this line of this day. */
export type EventCursor = { readonly day: string; readonly line: number };

export const parseCursor = (raw: string): EventCursor | undefined => {
  const match = /^(\d{4}-\d{2}-\d{2}):(\d+)$/.exec(raw);
  return match === null ? undefined : { day: match[1]!, line: Number(match[2]) };
};

/** The newest events that match, newest first. Reads days back only until the page is full. */
export const readEvents = async (directory: string, query: EventLogQuery): Promise<EventLogPageDto> => {
  const { after, before, limit, matches } = query;
  const events: LoggedEventDto[] = [];
  let last: EventCursor | undefined;
  for (const day of await eventDays(directory)) {
    if (before !== undefined && day > before.day) continue;
    // A file holds what was recorded that day, which never happened later.
    if (after !== undefined && day < after.slice(0, 10)) break;
    for (const { line, event } of (await readDay(directory, day)).toReversed()) {
      if (before !== undefined && day === before.day && line >= before.line) continue;
      if ((after !== undefined && event.at <= after) || !matches(event)) continue;
      // One more than asked for: there is an older page.
      if (events.length === limit && last !== undefined) return { events, older: `${last.day}:${last.line}` };
      events.push(event);
      last = { day, line };
    }
  }
  return { events };
};

/** The ids of every event still kept. */
export const recordedIds = async (directory: string): Promise<ReadonlySet<string>> => {
  const ids = new Set<string>();
  for (const day of await eventDays(directory))
    for (const { event } of await readDay(directory, day)) ids.add(event.id);
  return ids;
};

/** Remove the days that are older than the log keeps. */
export const pruneEvents = async (directory: string, now: Date = new Date()): Promise<void> => {
  const oldest = dayOf(new Date(now.getTime() - KEEP_DAYS * 24 * 60 * 60 * 1000));
  for (const day of await eventDays(directory)) {
    if (day >= oldest) continue;
    await unlink(join(directory, `${day}.jsonl`)).catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
    });
  }
};
