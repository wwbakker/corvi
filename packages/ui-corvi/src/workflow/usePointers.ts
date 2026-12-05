/** Every change's workflow position, per source, for the sidebar's step badges: one request per
 * reachable source, re-read when that source says changes moved. Keyed like the column's other
 * per-change facts, by `changeKey(source, id)`. */
import { useCallback, useEffect, useRef, useState } from "react";

import type { WorkflowPointerDto } from "@corvi/contracts/change-workflow";
import { useServerEvent } from "../app-root/events.ts";
import { changeKey, useAvailability, useSourceOwner } from "../app-root/sources/sources.ts";
import { statusOf } from "../app-root/sources/sourceOwner.ts";

export const useWorkflowPointers = (sources: readonly string[]): Record<string, WorkflowPointerDto> => {
  const owner = useSourceOwner();
  const availability = useAvailability();
  const [pointers, setPointers] = useState<Record<string, WorkflowPointerDto>>({});
  const latest = useRef({ sources, availability });
  latest.current = { sources, availability };
  // A list's identity: the local source is "", so an empty list and the local one must not both
  // read as "".
  const key = JSON.stringify([...new Set(sources)].sort());
  // Which of them answer: a source that comes back is read again at once.
  const reachable = JSON.stringify(
    [...new Set(sources)].filter((source) => statusOf(availability, source)._tag === "available").sort(),
  );
  // Per source, only the newest answer lands.
  const sequence = useRef(new Map<string, number>());

  const load = useCallback(() => {
    for (const source of new Set(latest.current.sources)) {
      if (statusOf(latest.current.availability, source)._tag !== "available") continue;
      const seq = (sequence.current.get(source) ?? 0) + 1;
      sequence.current.set(source, seq);
      owner
        .clientFor(source)
        .workflow.pointers()
        .then((found) => {
          if (sequence.current.get(source) !== seq) return;
          setPointers((all) => {
            const next: Record<string, WorkflowPointerDto> = {};
            // This source's entries are replaced as a whole: a detached workflow drops its badge.
            for (const [k, v] of Object.entries(all)) if (!k.startsWith(`${source}\n`)) next[k] = v;
            for (const [id, pointer] of Object.entries(found)) next[changeKey(source, id)] = pointer;
            return next;
          });
        })
        .catch(() => undefined);
    }
    // `key` and `reachable` stand for the sources: a new or returning one is read at once.
  }, [owner, key, reachable]);

  useEffect(load, [load]);
  useServerEvent("changes", load);
  useServerEvent("source", load);
  return pointers;
};
