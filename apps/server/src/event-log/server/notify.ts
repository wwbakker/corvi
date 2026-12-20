/** Whether an event tells the user, and how: the `notifications` setting of the workspace it
 * belongs to. The page still has the last word (it shows nothing about the window you are looking
 * at), and the host shows it. */
import { notificationLevelOf, type EventKind, type NoticeDto } from "@corvi/contracts/event-log";

import { settingsOf, workspaceById } from "../../workspace/server/index.ts";

/** The kinds the watcher notifies of, from the windows themselves: it also sees what never reaches
 * the log's own recording (an agent that reports through the terminal, a script's window kept
 * open), so the log only records these. */
const TOLD_BY_WINDOWS: ReadonlySet<EventKind> = new Set(["agent.input", "agent.done", "script.ended"]);

export const toldByWindows = (kind: EventKind): boolean => TOLD_BY_WINDOWS.has(kind);

/** The notice for an event of `workspace` (none: the global settings), or undefined when its kind is
 * off. */
export const noticeFor = (
  kind: EventKind,
  workspace: string | undefined,
  facts: Omit<NoticeDto, "kind" | "level" | "sound">,
): NoticeDto | undefined => {
  const settings = settingsOf(workspace === undefined ? undefined : workspaceById(workspace));
  const level = notificationLevelOf(settings.notifications, kind);
  if (level === "off") return undefined;
  return { ...facts, kind, level, sound: level === "sound" && settings.notificationSound };
};
