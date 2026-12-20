/** What the Events page shows, apart from drawing it. */
import type { EventLogPageDto, LoggedEventDto } from "@corvi/contracts/event-log";

/** The events on screen after the newest page was read again: the new ones on top of what was there,
 * so a list the user extended with older events keeps them. When the new page does not reach what
 * was there, the two do not join and only the new page is shown. */
export const withNewest = (shown: EventLogPageDto | null, newest: EventLogPageDto): EventLogPageDto => {
  if (shown === null) return newest;
  const ids = new Set(newest.events.map((event) => event.id));
  if (!shown.events.some((event) => ids.has(event.id))) return newest;
  const rest = shown.events.filter((event) => !ids.has(event.id));
  if (rest.length === 0) return newest;
  return { ...shown, events: [...newest.events, ...rest] };
};

export const withOlder = (shown: EventLogPageDto, older: EventLogPageDto): EventLogPageDto => {
  const ids = new Set(shown.events.map((event) => event.id));
  return { ...older, events: [...shown.events, ...older.events.filter((event) => !ids.has(event.id))] };
};

export type EventDay = { readonly day: string; readonly events: readonly LoggedEventDto[] };

/** The events under the local day each happened on, in the order they are listed. */
export const byDay = (events: readonly LoggedEventDto[]): readonly EventDay[] => {
  const days: { day: string; events: LoggedEventDto[] }[] = [];
  for (const event of events) {
    const day = new Date(event.at).toLocaleDateString(undefined, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    const last = days.at(-1);
    if (last?.day === day) last.events.push(event);
    else days.push({ day, events: [event] });
  }
  return days;
};

export const timeOfDay = (at: string): string =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
