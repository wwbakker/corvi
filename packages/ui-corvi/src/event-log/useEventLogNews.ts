/** Run `load` whenever something is added to a source's event log. */
import type { EventNameDto } from "@corvi/contracts/events";
import { useSourceEvents } from "../app-root/events.ts";

const RELEVANT: readonly EventNameDto[] = ["event-log"];

export const useEventLogNews = (source: string, load: () => void): void =>
  useSourceEvents(source, RELEVANT, load);
