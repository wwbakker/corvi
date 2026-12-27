/** The event log's vocabulary: what Corvi records as having happened, and how each kind of event
 * may tell you.
 *
 * Not to be confused with `./events.ts`, the names on the live stream: those say "read this again"
 * and are gone once sent. An entry here is a fact with a time, kept by the server that saw it. The
 * kinds are listed here only: the log, its filters, the notification settings and the CLI derive
 * from this list. */
import { Schema } from "effect";

/** How an event tells you: only in the log, a message inside Corvi, or a desktop notification as
 * well, without or with a sound. */
export const NotificationLevelSchema = Schema.Literals(["off", "toast", "silent", "sound"]);
export type NotificationLevel = typeof NotificationLevelSchema.Type;

/** The groups the kinds are listed under, in order. */
export const EVENT_GROUPS = [
  { id: "agents", label: "Agents" },
  { id: "subagents", label: "Subagents" },
  { id: "terminals", label: "Terminals" },
  { id: "changes", label: "Changes" },
  { id: "workflow", label: "Workflow" },
  { id: "questions", label: "Questions" },
  { id: "feedback", label: "Feedback" },
  { id: "schedules", label: "Schedules" },
  { id: "corvi", label: "Corvi" },
] as const;
export type EventGroup = (typeof EVENT_GROUPS)[number]["id"];

export const EventKindSchema = Schema.Literals([
  "agent.working",
  "agent.input",
  "agent.done",
  "subagent.created",
  "subagent.replied",
  "terminal.opened",
  "terminal.ended",
  "script.ended",
  "change.created",
  "change.phase",
  "change.completed",
  "change.cancelled",
  "change.reopened",
  "workflow.step",
  "workflow.halted",
  "question.asked",
  "question.answered",
  "feedback.created",
  "feedback.converted",
  "schedule.started",
  "schedule.skipped",
  "schedule.failed",
  "server.started",
  "migration.failed",
]);
export type EventKind = typeof EventKindSchema.Type;
export const EVENT_KINDS: readonly EventKind[] = EventKindSchema.literals;

type EventKindInfo = {
  readonly group: EventGroup;
  /** The kind, as a settings row and a filter name it. */
  readonly label: string;
  /** What it does until a setting says otherwise: what notified before there was a setting still
   * does, and nothing else starts to, but a question (like an agent that needs input it is for the user
   * to answer) and a scheduled run that failed. */
  readonly level: NotificationLevel;
};

export const EVENT_KIND_INFO: Readonly<Record<EventKind, EventKindInfo>> = {
  "agent.working": { group: "agents", label: "Agent starts working", level: "off" },
  "agent.input": { group: "agents", label: "Agent needs your input", level: "sound" },
  "agent.done": { group: "agents", label: "Agent is done", level: "sound" },
  "subagent.created": { group: "subagents", label: "Subagent created", level: "off" },
  "subagent.replied": { group: "subagents", label: "Subagent replied", level: "off" },
  "terminal.opened": { group: "terminals", label: "Terminal opened", level: "off" },
  "terminal.ended": { group: "terminals", label: "Terminal ended", level: "off" },
  "script.ended": { group: "terminals", label: "Script ended", level: "sound" },
  "change.created": { group: "changes", label: "Change created", level: "off" },
  "change.phase": { group: "changes", label: "Change moved to another phase", level: "off" },
  "change.completed": { group: "changes", label: "Change completed", level: "off" },
  "change.cancelled": { group: "changes", label: "Change cancelled", level: "off" },
  "change.reopened": { group: "changes", label: "Change reopened", level: "off" },
  "workflow.step": { group: "workflow", label: "Workflow moved to a step", level: "off" },
  "workflow.halted": { group: "workflow", label: "Workflow halted", level: "off" },
  "question.asked": { group: "questions", label: "Agent asked a question", level: "sound" },
  "question.answered": { group: "questions", label: "Questions answered", level: "off" },
  "feedback.created": { group: "feedback", label: "Feedback created", level: "off" },
  "feedback.converted": { group: "feedback", label: "Feedback became a change", level: "off" },
  "schedule.started": { group: "schedules", label: "Schedule started an agent", level: "off" },
  "schedule.skipped": { group: "schedules", label: "Scheduled run skipped", level: "off" },
  // Nobody was there to see it fail.
  "schedule.failed": { group: "schedules", label: "Scheduled run failed", level: "silent" },
  "server.started": { group: "corvi", label: "Corvi started", level: "off" },
  // Recorded while Corvi starts, before a page is there to be told.
  "migration.failed": { group: "corvi", label: "Old data could not be converted", level: "off" },
};

export const kindsOfGroup = (group: EventGroup): readonly EventKind[] =>
  EVENT_KINDS.filter((kind) => EVENT_KIND_INFO[kind].group === group);

const isLevel = Schema.is(NotificationLevelSchema);

/** The entries of a `notifications` setting whose level Corvi knows: the others read as not set, so
 * they do not hide what a wider scope says. */
export const knownLevels = (
  notifications: Readonly<Record<string, string>> | undefined,
): Record<string, NotificationLevel> =>
  Object.fromEntries(
    Object.entries(notifications ?? {}).filter((entry): entry is [string, NotificationLevel] =>
      isLevel(entry[1]),
    ),
  );

/** The level in effect for a kind, from the `notifications` setting of a scope. A value Corvi does
 * not know reads as not set. */
export const notificationLevelOf = (
  notifications: Readonly<Record<string, string>> | undefined,
  kind: EventKind,
): NotificationLevel => {
  const chosen = notifications?.[kind];
  return isLevel(chosen) ? chosen : EVENT_KIND_INFO[kind].level;
};

/** One thing that happened. */
export const LoggedEventSchema = Schema.Struct({
  id: Schema.String,
  /** When it happened, which can be before it was recorded (a terminal that ended while the server
   * was down). */
  at: Schema.String,
  kind: EventKindSchema,
  /** The workspace it belongs to, by its id on the server that recorded it; absent for an event of
   * the server itself. */
  workspace: Schema.optional(Schema.String),
  change: Schema.optional(Schema.String),
  /** The project of that workspace it is about. */
  project: Schema.optional(Schema.String),
  /** The terminal window it is about. It may be gone by now. */
  window: Schema.optional(Schema.String),
  /** The sentence a person reads, written when it happened: it still reads once what it names is
   * gone. */
  title: Schema.String,
  detail: Schema.optional(Schema.String),
});
export type LoggedEventDto = typeof LoggedEventSchema.Type;

/** A page of the log, newest first. */
export const EventLogPageSchema = Schema.Struct({
  events: Schema.Array(LoggedEventSchema),
  /** Where the next, older page starts: what to send as `before`. Absent at the end of the log. */
  older: Schema.optional(Schema.String),
});
export type EventLogPageDto = typeof EventLogPageSchema.Type;

/** The most events one read answers, and what it answers when it names no limit. */
export const EVENT_LOG_MAX_LIMIT = 500;
export const EVENT_LOG_DEFAULT_LIMIT = 100;

/** The payload of the stream's `notify`: something to tell the user, as the server decided it. A
 * remote server older than the event log sends no `kind` and no `level`: its notice is about a
 * window, and is shown as a desktop notification. */
export const NoticeSchema = Schema.Struct({
  kind: Schema.optional(EventKindSchema),
  level: Schema.optional(NotificationLevelSchema),
  /** Absent for an event of no change. With no project either, there is nothing to open. */
  change: Schema.optional(Schema.String),
  /** The project it is about, and its workspace on the server that says it: as in a logged event. */
  workspace: Schema.optional(Schema.String),
  project: Schema.optional(Schema.String),
  /** The window's backing session id, stable across reordering. */
  window: Schema.optional(Schema.String),
  /** What the window is called, or the event's sentence. */
  label: Schema.String,
  /** The presenter's own words, e.g. the first sentence of the agent's last answer. */
  note: Schema.optional(Schema.String),
  /** Why a window wants you, when its agent said. */
  reason: Schema.optional(Schema.Literals(["done", "input"])),
  /** The window closed with the run this is about: there is nothing left to look at or open. */
  closed: Schema.optional(Schema.Boolean),
  /** Whether the host should play a sound. */
  sound: Schema.Boolean,
});
export type NoticeDto = typeof NoticeSchema.Type;
