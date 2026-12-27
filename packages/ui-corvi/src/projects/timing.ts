/** A schedule's times as a person picks and reads them, over the cron expression in its file. */

export const REPEATS = ["day", "weekday", "week", "month", "cron"] as const;
export type Repeat = (typeof REPEATS)[number];

/** What the dialog's fields hold. The ones a repeat does not use keep what they had. */
export type Timing = {
  readonly repeat: Repeat;
  /** `HH:MM`. */
  readonly time: string;
  /** 0 is Sunday, as in cron. */
  readonly weekday: number;
  readonly monthDay: number;
  /** The expression itself, for a repeat of `cron`. */
  readonly cron: string;
};

export const REPEAT_LABELS: Readonly<Record<Repeat, string>> = {
  day: "Every day",
  weekday: "Every weekday",
  week: "Every week",
  month: "Every month",
  cron: "Cron expression",
};

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const NEW_TIMING: Timing = {
  repeat: "week",
  time: "09:00",
  weekday: 1,
  monthDay: 1,
  cron: "0 9 * * 1",
};

const SIMPLE = /^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}) \* (\*|1-5|[0-7])$/;

/** The fields for an expression: one the pickers cannot say stays an expression. */
export const timingOf = (cron: string): Timing => {
  const asCron: Timing = { ...NEW_TIMING, repeat: "cron", cron };
  const [, minute, hour, day, week] = SIMPLE.exec(cron.trim().replace(/\s+/g, " ")) ?? [];
  if (minute === undefined || hour === undefined || Number(minute) > 59 || Number(hour) > 23) return asCron;
  const at: Timing = { ...asCron, time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}` };
  if (day === "*" && week === "*") return { ...at, repeat: "day" };
  if (day === "*" && week === "1-5") return { ...at, repeat: "weekday" };
  if (day === "*") return { ...at, repeat: "week", weekday: Number(week) % 7 };
  if (week === "*" && Number(day) >= 1 && Number(day) <= 31)
    return { ...at, repeat: "month", monthDay: Number(day) };
  return asCron;
};

export const cronOf = ({ repeat, time, weekday, monthDay, cron }: Timing): string => {
  const [hour, minute] = time.split(":").map(Number);
  // A time field that is being typed in is empty.
  const at = `${minute ?? 0} ${hour ?? 0}`;
  switch (repeat) {
    case "day":
      return `${at} * * *`;
    case "weekday":
      return `${at} * * 1-5`;
    case "week":
      return `${at} * * ${weekday}`;
    case "month":
      return `${at} ${monthDay} * *`;
    case "cron":
      return cron.trim();
    default:
      return repeat satisfies never;
  }
};

/** "Every Monday at 09:00", or the expression itself. */
export const timingText = (cron: string): string => {
  const { repeat, time, weekday, monthDay } = timingOf(cron);
  switch (repeat) {
    case "day":
    case "weekday":
      return `${REPEAT_LABELS[repeat]} at ${time}`;
    case "week":
      return `Every ${WEEKDAYS[weekday] ?? ""} at ${time}`;
    case "month":
      return `Day ${monthDay} of every month at ${time}`;
    case "cron":
      return cron;
    default:
      return repeat satisfies never;
  }
};

/** A moment to come, on this computer's clock: "Mon 28 Dec, 09:00". */
export const momentText = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
