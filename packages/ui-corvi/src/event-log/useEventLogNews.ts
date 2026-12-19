/** Run `load` whenever something is added to a source's event log: the local server says `event-log`,
 * a remote workspace's server says it inside a `source` envelope. */
import { useCallback } from "react";

import { useServerEvent } from "../app-root/events.ts";

export function useEventLogNews(source: string, load: () => void): void {
  useServerEvent(
    "event-log",
    useCallback(() => {
      if (source === "") load();
    }, [source, load]),
  );
  useServerEvent(
    "source",
    useCallback(
      (raw: string) => {
        if (source === "") return;
        try {
          const envelope = JSON.parse(raw) as { source?: string; event?: string };
          if (envelope.source === source && envelope.event === "event-log") load();
        } catch {
          // An envelope that does not parse names no source: nothing to reload.
        }
      },
      [source, load],
    ),
  );
}
