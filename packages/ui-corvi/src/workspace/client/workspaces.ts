import { useCallback, useEffect, useRef, useState } from "react";
import type { CorviClient } from "@corvi/client";
import type { PageInfoDto } from "@corvi/contracts/api";
import type { EventNameDto } from "@corvi/contracts/events";
import { useSourceEvents } from "../../app-root/events.ts";
import { getPref, setPref } from "../../app-root/prefs.ts";
import { useSources } from "../../app-root/sources/sources.ts";
import type { Platform } from "@corvi/terminals/model";
import { DEFAULT_WORKSPACE, type WorkspaceDto } from "@corvi/contracts/config";

export type Workspace = {
  id: string;
  name: string;
  /** A remote workspace's target, when this context lives on another server. */
  remote?: WorkspaceDto["remote"];
  repositoriesDirectory?: string;
  env?: Record<string, string>;
};

/** "Everything, whichever context it belongs to" — a filter rather than a workspace, which is
 * why it is not one. */
export const ALL = "*";

/** What stands in when nothing is configured — the same default the server resolves, from the
 * pure vocabulary both halves share. */
export { DEFAULT_WORKSPACE };

// A cookie rather than localStorage: the app serves itself from a fresh port every launch, and
// localStorage is scoped to the port (see prefs.ts).
const CHOSEN = "corvi:workspace";

/**
 * Which context you are working in.
 *
 * Kept in the browser rather than on the server: two windows open on two clients is a reasonable
 * thing to want, and the server has no business having an opinion about which one you are
 * looking at.
 */
export function useWorkspaces(): {
  workspaces: readonly Workspace[];
  chosen: string;
  choose: (id: string) => void;
  current: Workspace | undefined;
  ready: boolean;
  platform: Platform;
} {
  // The list is the sources' (`SourcesProvider`), so the switcher and the sources cannot disagree.
  // Until it is known (`ready`), no list is shown. A moment of "everything" before the filter
  // arrives would be a moment of another client's work on the screen, which is the one thing a
  // workspace exists to prevent.
  const { workspaces, platform, ready } = useSources();
  const [chosen, setChosen] = useState<string>(() => getPref(CHOSEN) ?? ALL);

  const choose = (id: string): void => {
    setPref(CHOSEN, id);
    setChosen(id);
  };

  // A workspace that was removed from the config is not a filter any more — but only once we
  // know what the workspaces are.
  const current = workspaces.find((w) => w.id === chosen);
  return {
    workspaces,
    chosen: !ready || current ? chosen : ALL,
    choose,
    current,
    ready,
    platform,
  };
}

/** What can change whether a page has anything to show. */
const PAGES_EVENTS: readonly EventNameDto[] = ["changes"];

/** The extension pages a context offers, asked of that context's own server (`/api/pages`): which
 * extensions exist, what they contribute and whether there is anything on it is not the page's to
 * know. Asked again when the context changes, when its changes do, and on demand through `reload` (a
 * settings save toggles enablement without changing the context). A read that fails keeps the last
 * good pages. */
export function usePages(input: {
  readonly client: CorviClient;
  /** The workspace's source: `""` for the local server, a remote workspace's id otherwise. */
  readonly source: string;
  /** The id to send that server: the remote's own id for a remote workspace. */
  readonly workspace: string | undefined;
  /** The source's target generation: a retarget clears the list rather than showing the old
   * target's pages. */
  readonly generation: string;
  /** Whether the source may be asked now. A checking/unavailable source keeps its pages (same
   * generation) and is re-read on recovery. */
  readonly available: boolean;
}): { pages: readonly PageInfoDto[]; settled: boolean; reload: () => void } {
  const { client, source, workspace, generation, available } = input;
  const [pages, setPages] = useState<readonly PageInfoDto[]>([]);
  // Whether the list has answered for the current (source, workspace, generation). A retarget
  // clears the list while it re-reads; a caller that keeps the open page across that clear needs
  // to tell "clearing" from "the new target offers no pages".
  const [settled, setSettled] = useState(false);
  // The newest read wins: one for another context, or an older one answering late, is dropped.
  const loadSeq = useRef(0);
  const reload = useCallback((): void => {
    if (!available) return;
    const seq = ++loadSeq.current;
    client.workspaces
      .pages(workspace)
      .then((found) => {
        if (seq !== loadSeq.current) return;
        setPages(found);
        setSettled(true);
      })
      .catch(() => {
        if (seq === loadSeq.current) setSettled(true);
      });
  }, [client, source, workspace, generation, available]);
  // The list belongs to one (source, workspace, generation): a change to any of them must not
  // keep showing another context's pages.
  useEffect(() => {
    loadSeq.current += 1;
    setPages([]);
    setSettled(false);
  }, [source, workspace, client, generation]);
  useEffect(reload, [reload]);
  useSourceEvents(source, PAGES_EVENTS, reload);
  return { pages, settled, reload };
}

/** The pages the sidebar lists: those with something on them, and the one that is open, so that
 * emptying a page does not take away the entry you are on. */
export const listedPages = (
  pages: readonly PageInfoDto[],
  open: string | undefined,
): readonly PageInfoDto[] => pages.filter((page) => page.empty !== true || page.id === open);

/**
 * Which context a change belongs to. A change that names none belongs to the first context,
 * which is where a change written outside any workspace sits.
 */
export const workspaceOf = (
  change: { readonly workspace?: string },
  workspaces: readonly Workspace[],
): string => change.workspace ?? workspaces[0]?.id ?? ALL;

/** The changes of one context, or all of them. */
export const inWorkspace = <T extends { readonly workspace?: string }>(
  changes: T[],
  chosen: string,
  workspaces: readonly Workspace[],
): T[] => (chosen === ALL ? changes : changes.filter((c) => workspaceOf(c, workspaces) === chosen));
