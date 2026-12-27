/** Schedules on the wire: what a project's Schedules view lists and edits, and `corvi project schedule`
 * prints.
 *
 * A schedule is a file in a project's folder: when, and what an agent is asked each time. A run of it gives
 * that text to an agent of the project, which makes a change when the work belongs in one. */
import { Schema } from "effect";

/** What makes a file of a project's folder a schedule. The name before it is the schedule's id. */
export const SCHEDULE_EXTENSION = ".schedule.md";

/** Which agent of the project a run gives its text to: a new one each time, or its standing agent, which is
 * started when it is not running and otherwise gets the text once it is free. */
export const ScheduleAgentSchema = Schema.Literals(["new", "standing"]);
export type ScheduleAgent = typeof ScheduleAgentSchema.Type;

/** How one run went. `skipped`: an earlier run was not finished, its agent or a change it made. */
export const ScheduleRunSchema = Schema.Struct({
  /** The time it was due, or when it was asked for by hand. */
  at: Schema.String,
  outcome: Schema.Literals(["started", "skipped", "failed"]),
  /** Asked for by hand, rather than due. */
  manual: Schema.optional(Schema.Boolean),
  /** The terminal window of its agent. */
  window: Schema.optional(Schema.String),
  /** That agent is the project's standing one, which other work shares. */
  standing: Schema.optional(Schema.Boolean),
  /** When its agent got the text, which can be long after `at`. */
  startedAt: Schema.optional(Schema.String),
  /** When the standing agent was done with it: what that makes later is not of this run. */
  endedAt: Schema.optional(Schema.String),
  /** The changes its agent made; for a skipped run, the one that was still open. */
  changes: Schema.optional(Schema.Array(Schema.String)),
  /** Why it was skipped, or what failed. */
  detail: Schema.optional(Schema.String),
});
export type ScheduleRunDto = typeof ScheduleRunSchema.Type;

/** One schedule, as its file says, with how it went and when it runs next. */
export const ScheduleSchema = Schema.Struct({
  id: Schema.String,
  /** The file's name in the project's folder. */
  file: Schema.String,
  title: Schema.String,
  /** Five fields: minute, hour, day of the month, month, day of the week. */
  cron: Schema.String,
  /** The time zone `cron` is in; absent for the one of the server's computer. */
  timezone: Schema.optional(Schema.String),
  /** Whether a run waits while the workspace has as many changes working as `orchestratorMaxActive`
   * allows; absent, it starts on time. */
  waitForSlot: Schema.optional(Schema.Boolean),
  /** Absent is `new`. */
  agent: Schema.optional(ScheduleAgentSchema),
  enabled: Schema.Boolean,
  /** What the agent is asked. */
  text: Schema.String,
  /** The version of the file this was read from: what an edit names. */
  revision: Schema.String,
  /** Why it does not run, though it is on: the file does not read as a schedule. */
  problem: Schema.optional(Schema.String),
  /** When it runs next; absent while it does not. */
  next: Schema.optional(Schema.String),
  /** A run is due, and waits: for a slot (`waitForSlot`), or for the standing agent to be free. */
  waiting: Schema.optional(Schema.Literals(["slot", "agent"])),
  /** The last runs, newest first. */
  runs: Schema.Array(ScheduleRunSchema),
});
export type ScheduleDto = typeof ScheduleSchema.Type;

export const ScheduleListSchema = Schema.Struct({ schedules: Schema.Array(ScheduleSchema) });
export type ScheduleListDto = typeof ScheduleListSchema.Type;

export const ScheduleCreateSchema = Schema.Struct({
  title: Schema.String,
  cron: Schema.String,
  text: Schema.String,
  timezone: Schema.optional(Schema.String),
  waitForSlot: Schema.optional(Schema.Boolean),
  agent: Schema.optional(ScheduleAgentSchema),
});
export type ScheduleCreateDto = typeof ScheduleCreateSchema.Type;

/** An edit of the file, made against the version `revision` names. A field left out is kept; null takes
 * it out of the file. */
export const ScheduleUpdateSchema = Schema.Struct({
  revision: Schema.String,
  title: Schema.optional(Schema.String),
  cron: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  timezone: Schema.optional(Schema.NullOr(Schema.String)),
  waitForSlot: Schema.optional(Schema.Boolean),
  agent: Schema.optional(ScheduleAgentSchema),
  enabled: Schema.optional(Schema.Boolean),
});
export type ScheduleUpdateDto = typeof ScheduleUpdateSchema.Type;

/** The next times of a cron expression that is being typed. */
export const ScheduleTimesSchema = Schema.Struct({ next: Schema.Array(Schema.String) });
export type ScheduleTimesDto = typeof ScheduleTimesSchema.Type;
