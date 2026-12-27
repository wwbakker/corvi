/** Recording what happens, where it happens.
 *
 * `recordEvent` answers at once and never fails its caller: the write waits in one queue, so events
 * land in the order they were recorded and an operation is never held up by its own log. */
import { randomUUID } from "node:crypto";
import { Effect } from "effect";

import type { LoggedEventDto, NoticeDto } from "@corvi/contracts/event-log";
import { projectWindowsKey } from "@corvi/contracts/projects";

import { announce, sendNotice } from "../../capabilities/bus.ts";
import { readChange } from "../../change/server/store.ts";
import { workspaceOf } from "../../workspace/server/index.ts";
import { noticeFor, toldByWindows } from "./notify.ts";
import { appendEvent, eventsDirectory } from "./store.ts";

/** An event to record. `id` is given only for one that could be found twice; `at` only for one that
 * happened earlier. The workspace is the change's when it is left out. */
export type EventToRecord = Omit<LoggedEventDto, "id" | "at"> & {
  readonly id?: string;
  readonly at?: string;
};

/** An event found long after it happened is for the log, not for a notification. */
const NEWS_FOR_MS = 60_000;

let queue: Promise<void> = Promise.resolve();

const workspaceOfChange = async (id: string): Promise<string | undefined> => {
  const change = await Effect.runPromise(Effect.orElseSucceed(readChange(id), () => null));
  return change === null ? undefined : workspaceOf(change).id;
};

/** The notice an event that no window tells of is worth, as its workspace's settings say. */
export const noticeOfEvent = (event: LoggedEventDto): NoticeDto | undefined => {
  const { title, detail, change, project, workspace, window } = event;
  return noticeFor(event.kind, event.workspace, {
    label: title,
    ...(detail === undefined ? {} : { note: detail }),
    ...(change === undefined ? {} : { change }),
    ...(project === undefined || workspace === undefined
      ? {}
      : { project: projectWindowsKey(workspace, project) }),
    ...(window === undefined ? {} : { window }),
    // A terminal that ended has nothing left to open.
    ...(event.kind === "terminal.ended" ? { closed: true } : {}),
  });
};

const write = async (directory: string, event: LoggedEventDto): Promise<void> => {
  const workspace =
    event.workspace ?? (event.change === undefined ? undefined : await workspaceOfChange(event.change));
  const logged = { ...event, ...(workspace === undefined ? {} : { workspace }) };
  await appendEvent(directory, logged);
  announce("event-log");
  if (toldByWindows(event.kind) || Date.now() - Date.parse(event.at) > NEWS_FOR_MS) return;
  const notice = noticeOfEvent(logged);
  if (notice !== undefined) sendNotice(notice);
};

export const recordEvent = (event: EventToRecord): void => {
  // Where and when are fixed now, not when the queue gets to it.
  const directory = eventsDirectory();
  const full = { ...event, id: event.id ?? randomUUID(), at: event.at ?? new Date().toISOString() };
  queue = queue
    .then(() => write(directory, full))
    .catch((error: unknown) => console.error(`could not record the event ${event.kind}:`, error));
};

/** Once everything recorded so far is written. */
export const eventsWritten = (): Promise<void> => queue;
