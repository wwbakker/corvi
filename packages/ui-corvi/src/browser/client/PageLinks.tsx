/**
 * Web links in Corvi's own pages — a pull request on the dashboard, an issue, a link in a
 * feedback entry — go where the `pageLinkClick` setting says (`links.ts`), and a right click on
 * one offers both ways to open it.
 *
 * One listener for the whole page rather than one per link: the links are many and written by
 * many pages. A click is taken in the capture phase, before a page's own handler can stop it on
 * the way up (a row that opens on click stops its link's click from opening the row too). A link
 * to Corvi's own pages navigates as before, and so does a download.
 */
import { type JSX, useEffect, useState } from "react";
import { PointerMenu } from "../../app-root/ui/PointerMenu.tsx";
import { canOpenInTab, followLink, isWebLink, linkClicks, openExternal, openInTab } from "./links.ts";

/** The web link an event happened on, or undefined for anything else. */
export const pageLinkOf = (target: EventTarget | null, origin: string): string | undefined => {
  if (!(target instanceof Element)) return undefined;
  const anchor = target.closest("a[href]");
  if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute("download")) return undefined;
  const url = anchor.href;
  if (!isWebLink(url) || new URL(url).origin === origin) return undefined;
  return url;
};

export function PageLinks({ menuEnabled }: { menuEnabled: boolean }): JSX.Element | null {
  const [menu, setMenu] = useState<{ x: number; y: number; url: string } | null>(null);

  useEffect(() => {
    const click = (event: MouseEvent): void => {
      if (event.button !== 0) return;
      const url = pageLinkOf(event.target, window.location.origin);
      if (url === undefined) return;
      event.preventDefault();
      followLink(url, linkClicks().page);
    };
    document.addEventListener("click", click, true);
    return () => document.removeEventListener("click", click, true);
  }, []);

  // The menu follows the right-click setting: off, the page has no menus (`contextMenu.ts`). A
  // page that drew its own menu over the link has said so by preventing the default.
  useEffect(() => {
    if (!menuEnabled) return;
    const contextmenu = (event: MouseEvent): void => {
      if (event.defaultPrevented) return;
      const url = pageLinkOf(event.target, window.location.origin);
      if (url === undefined) return;
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY, url });
    };
    document.addEventListener("contextmenu", contextmenu);
    return () => document.removeEventListener("contextmenu", contextmenu);
  }, [menuEnabled]);

  // Anywhere else, Escape or leaving the window closes it. The menu stops its own pointerdown, so
  // a click on an item runs first.
  useEffect(() => {
    if (menu === null) return;
    const close = (): void => setMenu(null);
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", key);
    };
  }, [menu]);

  if (menu === null) return null;
  const run = (open: (url: string) => void): void => {
    setMenu(null);
    open(menu.url);
  };
  return (
    <PointerMenu x={menu.x} y={menu.y} className="window-menu link-menu">
      {canOpenInTab() && (
        <button role="menuitem" onClick={() => run(openInTab)}>
          Open in Corvi tab
        </button>
      )}
      <button role="menuitem" onClick={() => run(openExternal)}>
        Open in external browser
      </button>
      <button role="menuitem" onClick={() => run((url) => void navigator.clipboard?.writeText(url))}>
        Copy link
      </button>
    </PointerMenu>
  );
}
