/** An agent reading one of the change's browser tabs, answered by this page: only the app's window
 * holds a tab's page, so the server asks the pages showing the change (`browser-reads` on the
 * stream), and a page in the app answers through its window (`CorviHost.readBrowserTab`).
 *
 * A tab never shown here has no page yet: the read mounts it, out of sight, and is answered once its
 * page has loaded. A page in a real browser has no window to read through and never answers. */
import { useCallback, useEffect, useRef, useState } from "react";
import { ChangeId } from "@corvi/contracts/changes";
import type { BrowserPendingReadDto, BrowserReadKind, BrowserReadReplyDto } from "@corvi/contracts/browser";
import type { CorviClient } from "@corvi/client";

import { useServerEvent } from "../../app-root/events.ts";
import { hostOf } from "../../app-root/host.ts";

/** What reads one mounted tab's page. */
export type BrowserTabReader = (kind: BrowserReadKind) => Promise<BrowserReadReplyDto>;

export type BrowserReads = {
  /** A pane says its page can be read now, or (null) no longer. */
  readonly register: (tab: string, reader: BrowserTabReader | null) => void;
};

export function useBrowserReads({
  changeId,
  source,
  client,
  blocked,
  mount,
}: {
  changeId: string;
  /** `""` for the local server, the local workspace id for a remote one. */
  source: string;
  client: CorviClient;
  blocked: boolean;
  /** Mount a tab's pane, out of sight, so its page loads and can be read. */
  mount: (tab: string) => void;
}): BrowserReads {
  const able = hostOf()?.readBrowserTab !== undefined;
  const readers = useRef(new Map<string, BrowserTabReader>());
  // A reader that comes or goes is a reason to look at the waiting reads again.
  const [readersVersion, setReadersVersion] = useState(0);
  const [pending, setPending] = useState<readonly BrowserPendingReadDto[]>([]);
  // The reads this page has started answering: each is answered once.
  const answering = useRef(new Set<string>());

  const register = useCallback((tab: string, reader: BrowserTabReader | null) => {
    if (reader === null) readers.current.delete(tab);
    else readers.current.set(tab, reader);
    setReadersVersion((n) => n + 1);
  }, []);

  const look = useCallback(() => {
    if (!able || blocked) return;
    client.browser
      .pendingReads(ChangeId.make(changeId))
      .then((list) => setPending(list.reads))
      // A failed look waits for the next event: the read that was missed times out and says why.
      .catch(() => {});
  }, [able, blocked, client, changeId]);

  // A read can be waiting before the page opened the change.
  useEffect(look, [look]);

  useServerEvent(
    "browser-reads",
    useCallback(() => {
      if (source === "") look();
    }, [source, look]),
  );
  useServerEvent(
    "source",
    useCallback(
      (raw: string) => {
        if (source === "") return;
        try {
          const envelope = JSON.parse(raw) as { source?: string; event?: string };
          if (envelope.source === source && envelope.event === "browser-reads") look();
        } catch {
          // An envelope that does not parse names no source.
        }
      },
      [source, look],
    ),
  );

  const mountRef = useRef(mount);
  mountRef.current = mount;
  useEffect(() => {
    const waiting = new Set(pending.map((read) => read.request));
    // The reads the server no longer waits for are done with, answered here or not.
    for (const request of answering.current) if (!waiting.has(request)) answering.current.delete(request);
    for (const read of pending) {
      if (answering.current.has(read.request)) continue;
      const reader = readers.current.get(read.tab);
      if (reader === undefined) {
        mountRef.current(read.tab);
        continue;
      }
      answering.current.add(read.request);
      const id = ChangeId.make(changeId);
      reader(read.kind)
        .catch((cause: unknown): BrowserReadReplyDto => ({
          kind: "refused",
          reason: `the window could not read the tab: ${cause instanceof Error ? cause.message : String(cause)}`,
        }))
        .then((reply) => client.browser.answerRead(id, read.request, reply))
        // Another window answered first, or the read was no longer waited for: nothing to do.
        .catch(() => {});
    }
  }, [pending, readersVersion, client, changeId]);

  return { register };
}
