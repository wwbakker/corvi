/** A change's browser tabs as the page holds them: read when the change opens, read again whenever
 * its server says `browser` (an agent opened one, another device renamed one), and replaced by the
 * answer of every change this page makes itself, so nothing waits for the event to come round. */
import { useCallback, useEffect, useRef, useState } from "react";
import { ChangeId } from "@corvi/contracts/changes";
import type { BrowserTabDto } from "@corvi/contracts/browser";
import type { CorviClient } from "@corvi/client";

import { useServerEvent } from "../../app-root/events.ts";

export type BrowserTabs = {
  readonly tabs: readonly BrowserTabDto[];
  /** Whether the list has been read at all: an unread list is not an empty one. */
  readonly known: boolean;
  /** Take a list a change answered with, as the one now. */
  readonly apply: (tabs: readonly BrowserTabDto[]) => void;
  /** Take one tab a change answered with into the list as it is now. A read in flight still lands:
   * the answer says nothing about the other tabs, which may have changed meanwhile. */
  readonly replace: (tab: BrowserTabDto) => void;
  /** Read the list again. */
  readonly reload: () => void;
};

export function useBrowserTabs({
  changeId,
  source,
  client,
  blocked,
}: {
  changeId: string;
  /** `""` for the local server, the local workspace id for a remote one. */
  source: string;
  client: CorviClient;
  /** The change's workspace is unavailable: nothing would answer, so the last list stays. */
  blocked: boolean;
}): BrowserTabs {
  const [tabs, setTabs] = useState<readonly BrowserTabDto[]>([]);
  const [known, setKnown] = useState(false);
  // A read that comes back after a newer one started is stale: only the latest one lands.
  const generation = useRef(0);

  const reload = useCallback(() => {
    if (blocked) return;
    const mine = ++generation.current;
    client.browser
      .list(ChangeId.make(changeId))
      .then((list) => {
        if (mine !== generation.current) return;
        setTabs(list.tabs);
        setKnown(true);
      })
      // A failed read keeps what was there: the tabs are not gone because one read failed.
      .catch(() => {});
  }, [client, changeId, blocked]);

  // Another change's list is not this one's: start over when the change does.
  useEffect(() => {
    setTabs([]);
    setKnown(false);
  }, [changeId, source]);

  useEffect(reload, [reload]);

  const apply = useCallback((next: readonly BrowserTabDto[]) => {
    // A read in flight was asked before this change: it must not put the old list back.
    generation.current++;
    setTabs(next);
    setKnown(true);
  }, []);

  const replace = useCallback((tab: BrowserTabDto) => {
    setTabs((now) => now.map((one) => (one.id === tab.id ? tab : one)));
  }, []);

  useServerEvent(
    "browser",
    useCallback(() => {
      if (source === "") reload();
    }, [source, reload]),
  );
  useServerEvent(
    "source",
    useCallback(
      (raw: string) => {
        if (source === "") return;
        try {
          const envelope = JSON.parse(raw) as { source?: string; event?: string };
          if (envelope.source === source && envelope.event === "browser") reload();
        } catch {
          // An envelope that does not parse names no source: nothing to reload.
        }
      },
      [source, reload],
    ),
  );

  return { tabs, known, apply, replace, reload };
}
