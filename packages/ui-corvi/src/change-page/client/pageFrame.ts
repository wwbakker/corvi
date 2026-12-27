/** What the pages with a terminal in the middle (a change's, a project's) share of their frame. */
import { type RefObject, useLayoutEffect } from "react";

/** The chrome's height, for the navigation column: its edge line starts where the chrome's own
 * line runs, and the column is not a descendant that could read it. Measured, because a tab row
 * that wraps is a taller chrome (app-root/styles/layout.css, `--column-edge-top`). */
export const useChromeHeight = (chrome: RefObject<HTMLElement | null>): void => {
  useLayoutEffect(() => {
    const element = chrome.current;
    if (element === null) return;
    const root = document.documentElement;
    const publish = (): void =>
      root.style.setProperty("--change-chrome-height", `${element.getBoundingClientRect().height}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--change-chrome-height");
    };
  }, [chrome]);
};

/** The element the window list's key sits on: the row's last window, because the strip around it
 * is `display: contents` and has no box of its own to put a keycap on. With no windows there is
 * nothing to pick, so the entry has no element and takes no key — a key that would open an empty
 * list is the same lie as a key on a control that is not there. Read from the page rather than
 * from the render that registered the group: the group's factory runs when the keys come up, and
 * the windows are whatever is there then. */
export const windowListTarget = (tabRow: HTMLElement | null): HTMLElement | null => {
  const tabs = tabRow?.querySelectorAll<HTMLElement>("nav.window-tabs [data-row-index]");
  return tabs === undefined || tabs.length === 0 ? null : (tabs[tabs.length - 1] ?? null);
};
