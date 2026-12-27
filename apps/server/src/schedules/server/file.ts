/** A schedule's file: Markdown whose frontmatter says when, and whose text is what the agent is asked. */
import { Cron, Result } from "effect";

import type { ScheduleAgent } from "@corvi/contracts/schedules";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";

/** A file that reads as a schedule. */
export type Schedule = {
  readonly title: string;
  readonly cron: string;
  readonly timezone?: string;
  readonly waitForSlot?: boolean;
  /** Absent is `new`. */
  readonly agent?: ScheduleAgent;
  readonly enabled: boolean;
  readonly text: string;
};

const CRON_FIELDS = "five fields: minute, hour, day of the month, month and day of the week";

/** The times of a cron expression, or why it has none. `Cron` itself also takes a sixth field, seconds,
 * and throws when asked for the next time of a day that never comes (31 February). */
export const parseTiming = (cron: string, timezone?: string): Result.Result<Cron.Cron, string> => {
  if (cron.trim().split(/\s+/).length !== 5) return Result.fail(`cron: needs ${CRON_FIELDS}`);
  const parsed = Cron.parse(cron.trim(), timezone);
  if (Result.isFailure(parsed)) {
    const zoneIsWrong = timezone !== undefined && Result.isSuccess(Cron.parse(cron.trim()));
    return Result.fail(
      zoneIsWrong
        ? `timezone: "${timezone}" is not a time zone, such as Europe/Amsterdam`
        : `cron: ${parsed.failure.message}`,
    );
  }
  try {
    Cron.next(parsed.success);
    return Result.succeed(parsed.success);
  } catch {
    return Result.fail("cron: this day never comes");
  }
};

/** The first `count` times after `now`. */
export const nextTimes = (timing: Cron.Cron, now: Date, count: number): readonly Date[] =>
  Array.from({ length: count }).reduce<readonly Date[]>(
    (times) => [...times, Cron.next(timing, times.at(-1) ?? now)],
    [],
  );

/** An optional text field: absent and empty are the same, anything but text is a reason. */
const textField = (value: unknown, name: string, reasons: string[]): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    reasons.push(`${name}: must be text`);
    return undefined;
  }
  return value.trim() || undefined;
};

/** The schedule a file's text says, or everything that keeps it from being one. Keys Corvi does not know
 * are the user's own. */
export const parseSchedule = (text: string): Result.Result<Schedule, readonly string[]> => {
  const parts = splitFrontmatter(text);
  if (
    parts === undefined ||
    typeof parts.fields !== "object" ||
    parts.fields === null ||
    Array.isArray(parts.fields)
  )
    return Result.fail([
      "no frontmatter that reads as YAML: it starts with a --- block, and a cron that starts with * needs quotes",
    ]);
  const fields = parts.fields as Readonly<Record<string, unknown>>;
  const reasons: string[] = [];

  const title = textField(fields["title"], "title", reasons);
  if (title === undefined && reasons.length === 0) reasons.push("title: required");
  const timezone = textField(fields["timezone"], "timezone", reasons);
  const cron = textField(fields["cron"], "cron", reasons);
  if (cron === undefined) {
    if (!reasons.some((reason) => reason.startsWith("cron:"))) reasons.push(`cron: required, ${CRON_FIELDS}`);
  } else {
    const timing = parseTiming(cron, timezone);
    if (Result.isFailure(timing)) reasons.push(timing.failure);
  }
  const waitForSlot = fields["waitForSlot"] ?? false;
  if (typeof waitForSlot !== "boolean") reasons.push("waitForSlot: must be true or false");
  const agent = fields["agent"] ?? "new";
  if (agent !== "new" && agent !== "standing") reasons.push("agent: must be new or standing");
  const enabled = fields["enabled"] ?? true;
  if (typeof enabled !== "boolean") reasons.push("enabled: must be true or false");
  if (parts.body === "") reasons.push("the text is empty: it is what the agent is asked");

  if (reasons.length > 0 || title === undefined || cron === undefined || typeof enabled !== "boolean")
    return Result.fail(reasons);
  return Result.succeed({
    title,
    cron,
    ...(timezone === undefined ? {} : { timezone }),
    ...(waitForSlot === true ? { waitForSlot } : {}),
    ...(agent === "standing" ? { agent } : {}),
    enabled,
    text: parts.body,
  });
};
