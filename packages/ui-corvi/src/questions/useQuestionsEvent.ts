/** Run `load` whenever the questions of a source change. A change created, finished or given a
 * workflow moves what is listed too, so `changes` counts the same way. */
import type { EventNameDto } from "@corvi/contracts/events";
import { useSourceEvents } from "../app-root/events.ts";

const RELEVANT: readonly EventNameDto[] = ["questions", "changes"];

export const useQuestionsEvent = (source: string, load: () => void): void =>
  useSourceEvents(source, RELEVANT, load);
