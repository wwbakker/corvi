/**
 * The disk's directories in the file browser's directories-only mode: what the repository browser
 * and the settings page's directory picker walk. It opens on the directory the server resolves for
 * the request (an explicit path, or the workspace's repositories directory) and can go up from
 * there to the root of the disk.
 *
 * Dot-directories are withheld unless "Show hidden" asks for them: the server leaves them out, so
 * ticking the box lists afresh (a new provider), from the directory on screen.
 */
import { type JSX, useEffect, useMemo, useState } from "react";
import type { CorviClient } from "@corvi/client";
import type { Decoration, FileEntry, FileRoot, HostMenuItem } from "@corvi/ui-file-browser/browser";
import { apiClient } from "../../app-root/api.ts";
import { FileBrowserPane } from "../../file-browser/FileBrowserPane.tsx";
import { absolutePathOf, browserPathOf, diskProvider, type DiskProvider } from "./diskProvider.ts";
import { fetchListing } from "./repoListing.ts";

export function DiskBrowser({
  path,
  workspace,
  client = apiClient,
  label,
  leaderGroup,
  autoFocus = false,
  decorate,
  menuItems,
  onPick,
  onPlace,
}: {
  /** Where to open: an absolute directory (the server expands `~`); the workspace's repositories
   * directory when absent. */
  path?: string | undefined;
  workspace?: string | undefined;
  /** The source to read through: the local server, or a remote workspace's gateway client. */
  client?: CorviClient;
  /** What assistive technology calls the tree. */
  label: string;
  leaderGroup: string;
  autoFocus?: boolean;
  decorate?: (entry: FileEntry, disk: DiskProvider) => Decoration | undefined;
  menuItems?: (entries: readonly FileEntry[], disk: DiskProvider) => readonly HostMenuItem[];
  /** Enter or a double-click on a directory, as an absolute path. */
  onPick?: (directory: string, disk: DiskProvider) => boolean | void;
  /** The directory the picker is on now, as an absolute path: the cursor's, or the tree's top. */
  onPlace?: (directory: string) => void;
}): JSX.Element {
  const [start, setStart] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);

  // Where it opens, as the server resolves it; each new place to open asks again.
  useEffect(() => {
    let alive = true;
    setStart(null);
    setError(null);
    fetchListing(
      { ...(path === undefined ? {} : { path }), ...(workspace === undefined ? {} : { workspace }) },
      client,
    )
      .then((listing) => {
        if (!alive) return;
        setStart(browserPathOf(listing.path));
        onPlace?.(listing.path);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [path, workspace, client]);

  const disk = useMemo(() => diskProvider({ hidden, workspace, client }), [hidden, workspace, client]);
  const roots: readonly FileRoot[] = useMemo(
    () => [{ id: `disk:${hidden ? "all" : "shown"}`, label: "Disk", provider: disk, readOnly: true }],
    [disk, hidden],
  );

  if (error !== null) return <div className="error-banner">{error}</div>;
  if (start === null) return <p className="hint">loading…</p>;
  return (
    <div className="disk-browser">
      <FileBrowserPane
        leaderGroup={leaderGroup}
        label={label}
        roots={roots}
        mode="directories"
        start={start}
        autoFocus={autoFocus}
        onCursorChange={(entry, top) => {
          const at = entry?.path ?? top;
          setStart(top);
          onPlace?.(absolutePathOf(at));
        }}
        {...(onPick ? { onPick: (dir: string) => onPick(absolutePathOf(dir), disk) } : {})}
        {...(decorate ? { decorate: (entry: FileEntry) => decorate(entry, disk) } : {})}
        {...(menuItems ? { menuItems: (entries: readonly FileEntry[]) => menuItems(entries, disk) } : {})}
      />
      <label className="disk-hidden">
        <input type="checkbox" checked={hidden} onChange={(event) => setHidden(event.target.checked)} />
        Show hidden directories
      </label>
    </div>
  );
}
