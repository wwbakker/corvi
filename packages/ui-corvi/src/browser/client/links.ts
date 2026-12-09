/**
 * Where a web link goes: into a browser tab of the change on screen, or to the system's browser.
 *
 * Two places click links — a terminal, and Corvi's own pages — and each has its setting for a left
 * click (`terminalLinkClick`, `pageLinkClick`: a tab, the system's browser, or nothing). The
 * right-click menus offer both ways whatever the setting says. The change page on screen lends
 * its tabs while it is mounted (`useLinkTabs`); with none — another page, a finished change — a
 * link that would open in a tab goes to the system's browser instead.
 */
import { useEffect, useRef } from "react";
import { DEFAULT_LINK_CLICK, type LinkClick } from "@corvi/contracts/config";
import { hostOf } from "../../app-root/host.ts";

/** Whether a URL is one a browser tab shows: a web page. A `mailto:` or anything else is the
 * system's to open. */
export const isWebLink = (url: string): boolean => {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

/** Open a link in the system's browser. In the app the host opens it: the window keeps every
 * `localhost` address as its own page, which is exactly where a dev server is. */
export const openExternal = (url: string): void => {
  const host = hostOf();
  if (host?.openExternal !== undefined && isWebLink(url)) host.openExternal(url);
  else window.open(url, "_blank", "noopener,noreferrer");
};

let tabOpener: ((url: string) => void) | undefined;

/** Whether a link can open in a tab now: a change page that takes tabs is on screen. */
export const canOpenInTab = (): boolean => tabOpener !== undefined;

/** Open a link in a tab of the change on screen, or, with none, in the system's browser. */
export const openInTab = (url: string): void => {
  if (tabOpener !== undefined && isWebLink(url)) tabOpener(url);
  else openExternal(url);
};

/** What a left click on a link does, by the setting. */
export const followLink = (url: string, click: LinkClick): void => {
  if (click === "tab") openInTab(url);
  else if (click === "external") openExternal(url);
};

/** The change page lends its tabs while it is mounted and able to open one; undefined lends none.
 * The latest function is the one called, so a page that renders again lends no stale one. */
export const useLinkTabs = (open: ((url: string) => void) | undefined): void => {
  const latest = useRef(open);
  latest.current = open;
  const lends = open !== undefined;
  useEffect(() => {
    if (!lends) return;
    const opener = (url: string): void => latest.current?.(url);
    tabOpener = opener;
    return () => {
      if (tabOpener === opener) tabOpener = undefined;
    };
  }, [lends]);
};

/** The settings in effect, as the app last read them. */
let clicks: { terminal: LinkClick; page: LinkClick } = {
  terminal: DEFAULT_LINK_CLICK,
  page: DEFAULT_LINK_CLICK,
};
export const setLinkClicks = (next: { terminal: LinkClick; page: LinkClick }): void => {
  clicks = next;
};
export const linkClicks = (): { terminal: LinkClick; page: LinkClick } => clicks;
