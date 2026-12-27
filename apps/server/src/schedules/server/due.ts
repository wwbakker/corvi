/** When a schedule runs, worked out from what is remembered of it. */
import { Cron, Result } from "effect";

import { parseTiming, type Schedule } from "./file.ts";

/** From when a schedule's times count, and for which timing. */
export type Counting = {
  /** The timing it was looked at with, or `off` while it does not run. */
  readonly timing: string;
  /** Times after this one count. A run moves it to the time it ran for. */
  readonly since: string;
};

export type Look =
  | { readonly _tag: "Nothing" }
  /** It is new, its timing changed, or it was turned on or off: its times count from now. */
  | { readonly _tag: "CountFrom"; readonly counting: Counting }
  | { readonly _tag: "Due"; readonly at: Date };

const OFF = "off";

/** What a look at `now` finds. However many times passed since the last look, at most the latest is due:
 * the computer slept, or Corvi was closed, and one run makes up for them all. */
export const lookAt = (
  schedule: Pick<Schedule, "cron" | "timezone">,
  /** Whether it runs at all: it is on, and its project is not archived. */
  active: boolean,
  counting: Counting | undefined,
  now: Date,
): Look => {
  const timing = active ? `${schedule.cron} ${schedule.timezone ?? ""}`.trim() : OFF;
  if (counting === undefined || counting.timing !== timing)
    return { _tag: "CountFrom", counting: { timing, since: now.toISOString() } };
  if (!active) return { _tag: "Nothing" };
  const parsed = parseTiming(schedule.cron, schedule.timezone);
  if (Result.isFailure(parsed)) return { _tag: "Nothing" };
  const at = Cron.prev(parsed.success, now);
  return at.getTime() > Date.parse(counting.since) ? { _tag: "Due", at } : { _tag: "Nothing" };
};
