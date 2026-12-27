/** What a listener that was away missed, from the event log: it records what happens whether anyone
 * listens or not. */
import { Effect } from "effect";

import type { LoggedEventDto, NoticeDto } from "@corvi/contracts/event-log";

import type { MissedNotice } from "../../capabilities/bus.ts";
import { wantsYou } from "../../terminals/server/attention.ts";
import {
  allWindows,
  endedRuns,
  orchestratorWindows,
  projectWindows,
  type PresentedWindow,
} from "../../terminals/server/index.ts";
import type { EndedRun, ProjectWindows } from "../../terminals/server/window-reads.ts";
import { toldByWindows } from "./notify.ts";
import { eventsWritten, noticeOfEvent } from "./record.ts";
import { eventsDirectory, readEvents } from "./store.ts";
import { endedRunNotice, windowNotice } from "./window-notices.ts";

/** Older than this is no news any more: it is in the event log. */
const NEWS_FOR_MS = 60 * 60 * 1000;
const MOST = 20;

/** The windows as they are now, by change, and those of the projects and their orchestrators. */
export type WindowsNow = {
  readonly windows: Readonly<Record<string, readonly PresentedWindow[]>>;
  readonly ended: readonly EndedRun[];
  readonly projects: readonly ProjectWindows[];
};

/** The notice an event is still worth. One about a window says how that window is now, and is nothing
 * once it no longer wants you: its agent went on, or you were there. */
const noticeNow = (event: LoggedEventDto, now: WindowsNow): NoticeDto | undefined => {
  if (!toldByWindows(event.kind)) return noticeOfEvent(event);
  const { change, window: id } = event;
  if (change === undefined) {
    const project = now.projects.find(
      (one) =>
        one.project === event.project &&
        one.workspace === event.workspace &&
        (one.orchestrator === true) === (event.orchestrator === true),
    );
    const window = project?.windows.find((one) => one.id === id);
    const wants = window === undefined ? "no" : wantsYou(window);
    return project === undefined || window === undefined || wants === "no"
      ? undefined
      : windowNotice(project, event.workspace, window, wants);
  }
  const window = now.windows[change]?.find((one) => one.id === id);
  if (window !== undefined) {
    const wants = wantsYou(window);
    return wants === "no" ? undefined : windowNotice({ change }, event.workspace, window, wants);
  }
  const run =
    event.kind === "script.ended"
      ? now.ended.find((one) => one.change === change && one.window === id)
      : undefined;
  return run === undefined ? undefined : endedRunNotice(run, event.workspace);
};

/** The notices for `events` (newest first), oldest first: one for each window. */
export const noticesFor = (events: readonly LoggedEventDto[], now: WindowsNow): readonly MissedNotice[] => {
  const told = new Set<string>();
  return events
    .flatMap((event) => {
      if (toldByWindows(event.kind)) {
        const { change, workspace, project, orchestrator } = event;
        const owner = change ?? [workspace, project, orchestrator === true];
        const window = JSON.stringify([owner, event.window]);
        if (told.has(window)) return [];
        told.add(window);
      }
      const notice = noticeNow(event, now);
      return notice === undefined ? [] : [{ at: Date.parse(event.at), notice }];
    })
    .slice(0, MOST)
    .toReversed();
};

/** What notified after `since`, an hour back at most. A log or a terminal host that cannot be read
 * leaves out what it would have told: the listener is connected either way. */
export const missedNotices = (since: Date): Effect.Effect<readonly MissedNotice[]> =>
  Effect.gen(function* () {
    // What happened just before the listener came may still wait to be written.
    yield* Effect.promise(eventsWritten);
    const now = Date.now();
    const after = new Date(Math.max(since.getTime(), now - NEWS_FOR_MS)).toISOString();
    const { events } = yield* Effect.tryPromise(() =>
      readEvents(eventsDirectory(), { after, matches: () => true, limit: 500 }),
    ).pipe(Effect.orElseSucceed((): { events: readonly LoggedEventDto[] } => ({ events: [] })));
    if (events.length === 0) return [];
    const windows = yield* Effect.orElseSucceed(allWindows(), () => ({}));
    const ended = yield* Effect.orElseSucceed(endedRuns(), () => []);
    const projects = yield* Effect.orElseSucceed(projectWindows(), () => []);
    const orchestrators = yield* Effect.orElseSucceed(orchestratorWindows(), () => []);
    return noticesFor(events, { windows, ended, projects: [...projects, ...orchestrators] });
  });
