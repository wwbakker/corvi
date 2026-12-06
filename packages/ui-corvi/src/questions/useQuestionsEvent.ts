/** Run `load` whenever the questions of a source change: the local server says `questions`, and a
 * remote workspace's server says it inside a `source` envelope. A change created, finished or
 * given a workflow moves what is listed too, so `changes` counts the same way. */
import { useCallback } from "react";

import { useServerEvent } from "../app-root/events.ts";

const RELEVANT: readonly string[] = ["questions", "changes"];

export function useQuestionsEvent(source: string, load: () => void): void {
  const local = useCallback(() => {
    if (source === "") load();
  }, [source, load]);
  useServerEvent("questions", local);
  useServerEvent("changes", local);
  useServerEvent(
    "source",
    useCallback(
      (raw: string) => {
        if (source === "") return;
        try {
          const envelope = JSON.parse(raw) as { source?: string; event?: string };
          if (envelope.source === source && RELEVANT.includes(envelope.event ?? "")) load();
        } catch {
          // An envelope that does not parse names no source: nothing to reload.
        }
      },
      [source, load],
    ),
  );
}
