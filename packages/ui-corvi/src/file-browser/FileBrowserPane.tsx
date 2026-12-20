/**
 * The file browser as Corvi's screens use it: `@corvi/ui-file-browser`'s `FileBrowser`, with its
 * controls in leader mode. `Ctrl+Space` lays a positional keycap on each control in the order they
 * are laid out (the root, the address, the toolbar, the filter), or one on all of them that numbers
 * them, where the page's row is taken; and a menu the browser opens is numbered like every other
 * menu in Corvi. The browser itself knows nothing of the leader; it
 * hands its controls over through `FileBrowserHandle`.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import { FileBrowser, type FileBrowserHandle, type FileBrowserProps } from "@corvi/ui-file-browser/browser";
import { type LeaderTarget, useLeaderGroup, useLeaderMenu } from "../app-root/keyboard/leader.tsx";

export function FileBrowserPane({
  leaderGroup,
  leaderKey,
  autoFocus = false,
  ...props
}: Omit<FileBrowserProps, "ref" | "onMenuChange"> & {
  /** The leader group's id: unique on the page. */
  readonly leaderGroup: string;
  /** The one key that numbers the controls, on a page whose own row has keys already. Without it
   * each control takes a letter of that row. */
  readonly leaderKey?: string;
  /** The tree takes the keyboard when the pane comes in: a dialog that opens on it. */
  readonly autoFocus?: boolean;
}): JSX.Element {
  const handle = useRef<FileBrowserHandle>(null);
  const focusFirst = useRef(autoFocus);
  useEffect(() => {
    if (focusFirst.current) handle.current?.focusTree();
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);

  /** None while the host hides the pane: its keys then have nothing to reach. */
  const controls = (): readonly LeaderTarget[] => {
    const all = handle.current?.controls() ?? [];
    return all.some(({ element }) => element?.checkVisibility() === true)
      ? all.map(({ element, run, keep }) => ({ element, run, keep }))
      : [];
  };
  useLeaderGroup(leaderGroup, leaderKey ?? "asdfghjkl", () =>
    leaderKey === undefined
      ? controls().map((control) => ({ kind: "target" as const, ...control }))
      : [{ kind: "selector" as const, items: controls }],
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
