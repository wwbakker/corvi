/**
 * The file browser as Corvi's screens use it: `@corvi/ui-file-browser`'s `FileBrowser`, with its
 * controls in leader mode. `Ctrl+Space` lays a positional keycap on each control in the order they
 * are laid out (the root, the address, the toolbar, the filter), and a menu the browser opens is
 * numbered like every other menu in Corvi. The browser itself knows nothing of the leader; it
 * hands its controls over through `FileBrowserHandle`.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import { FileBrowser, type FileBrowserHandle, type FileBrowserProps } from "@corvi/ui-file-browser/browser";
import { useLeaderGroup, useLeaderMenu } from "../app-root/keyboard/leader.tsx";

export function FileBrowserPane({
  leaderGroup,
  leaderKeys = "asdfghjkl",
  autoFocus = false,
  ...props
}: Omit<FileBrowserProps, "ref" | "onMenuChange"> & {
  /** The leader group's id: unique on the page. */
  readonly leaderGroup: string;
  /** The keys the controls take, in order: a page's own row by default. */
  readonly leaderKeys?: string;
  /** The tree takes the keyboard when the pane comes in: a dialog that opens on it. */
  readonly autoFocus?: boolean;
}): JSX.Element {
  const handle = useRef<FileBrowserHandle>(null);
  const focusFirst = useRef(autoFocus);
  useEffect(() => {
    if (focusFirst.current) handle.current?.focusTree();
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);

  useLeaderGroup(leaderGroup, leaderKeys, () =>
    (handle.current?.controls() ?? []).map((control) => ({
      kind: "target" as const,
      element: control.element,
      run: control.run,
      keep: control.keep,
    })),
  );
  useLeaderMenu(menuOpen, () => ({
    items: () => (handle.current?.menu()?.items() ?? []).map((item) => ({ element: item.element })),
    outline: () => handle.current?.menu()?.outline() ?? null,
    close: () => handle.current?.menu()?.close(),
  }));

  // An open menu is a layer of the mode: Escape closes it and the keycaps stay. The leader finds
  // one by this mark on the page, which the browser leaves to its host to set.
  useEffect(() => {
    if (menuOpen) handle.current?.menu()?.outline()?.setAttribute("data-leader-menu", "");
  }, [menuOpen]);

  const onMenuChange = useCallback((open: boolean) => setMenuOpen(open), []);
  return <FileBrowser {...props} ref={handle} onMenuChange={onMenuChange} />;
}
