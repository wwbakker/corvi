/**
 * Which of the views of a change or a project shows on its page, and how it sits there: beside the
 * terminal, over the whole page, or not at all. Which view is open is the page's URL; this reads it,
 * keeps what the session remembers of it (`remember.ts`), and holds the panel's width and whether the
 * view is maximized. The rules themselves are `changeTabs.ts`.
 */
import { type RefObject, useEffect, useState } from "react";
import type { Page } from "../../app-root/Sidebar.tsx";
import { lastOpenedViewOf, maximizedOf, seeMaximized, seeView } from "../../app-root/remember.ts";
import type { ResizeEdge } from "../../app-root/ui/ResizeEdge.tsx";
import { usePanelWidth } from "./ChangePanel.tsx";
import { NO_VIEW, type PanelLayout, panelLayout, toggledPage, type ViewNavItem } from "./changeTabs.ts";

export type ViewPanel = {
  /** The views the strip shows. */
  readonly nav: readonly ViewNavItem[];
  /** The view that shows, by its id; `terminals` is none. */
  readonly activeId: string;
  readonly activeTitle: string;
  readonly layout: PanelLayout;
  /** Whether the view has a header. One that always has the whole page has none: it has nothing to
   * maximize, and its button in the strip names and hides it. */
  readonly headed: boolean;
  /** The panel's width, and the edge that changes it. */
  readonly edge: ResizeEdge;
  readonly maximized: boolean;
  /** Maximize the view or put it back beside the terminal; undefined where it has the whole page
   * either way. */
  readonly toggleMaximized: (() => void) | undefined;
  /** Hide the view; undefined where nothing is behind it. */
  readonly hide: (() => void) | undefined;
  /** A view's button in the strip: open it, or hide it when it is the open one. */
  readonly toggleView: (id: string) => void;
  /** Put the terminal's place on screen: a maximized view goes back beside it, and one that cannot
   * sit beside it closes. */
  readonly showMain: () => void;
};

export const useViewPanel = ({
  memoryKey,
  page,
  nav,
  resolve,
  home,
  known,
  nothingOpen,
  body,
  onOpenPage,
}: {
  /** Whose page this is, as the session's memory keys it. */
  readonly memoryKey: string;
  /** The page the URL names. */
  readonly page: Page;
  /** The views there are, in the strip's order. */
  readonly nav: readonly ViewNavItem[];
  /** The view a page's id is: itself, or `home` for one nobody offers. */
  readonly resolve: (page: Page) => string;
  /** The view that stands in for one that is not there. */
  readonly home: string;
  /** Whether every view there is has been read: until then a page may resolve to `home` only because
   * its own view is not known yet. */
  readonly known: boolean;
  /** There is no terminal window and no browser tab for a view to sit beside. */
  readonly nothingOpen: boolean;
  /** The row the terminal and the panel share. */
  readonly body: RefObject<HTMLElement | null>;
  readonly onOpenPage: (page: Page) => void;
}): ViewPanel => {
  // The view to come back to: opening a change lands where you left it — its Plan until there is a
  // memory. Remembered for the session and deliberately forgotten by a restart (remember.ts). No view
  // counts: coming back lands on the terminal alone, at the window that was active, which the server
  // keeps. A page that reads as the home view only because the views are still unread is not a view
  // you opened: what is remembered stays until they say which it is.
  const shown = resolve(page);
  useEffect(() => {
    if (shown === home && page !== home && !known) return;
    seeView(memoryKey, shown);
  }, [memoryKey, page, shown, home, known]);

  // Maximized is kept from one view to the next, and over once the terminal is alone on the page,
  // whichever way it got there.
  const [maximized, setMaximized] = useState(() => maximizedOf(memoryKey));
  useEffect(() => {
    if (page === NO_VIEW) setMaximized(false);
  }, [page]);
  useEffect(() => seeMaximized(memoryKey, maximized), [memoryKey, maximized]);

  // With nothing open and no view either, the last one that was shows. The URL stays, so a first
  // terminal opened from there shows alone. A URL naming an id nobody offers — a tab that has gone, a
  // typo — resolves to the home view, so the page still renders.
  const activeId = nothingOpen && page === NO_VIEW ? resolve(lastOpenedViewOf(memoryKey, home)) : shown;

  const { edge, narrow } = usePanelWidth(body);
  // How the view would sit beside an open terminal, were it not maximized.
  const ownLayout = panelLayout(activeId, nav, { narrow });

  return {
    nav,
    activeId,
    activeTitle: nav.find((item) => item.id === activeId)?.title ?? "",
    layout: panelLayout(activeId, nav, { narrow, maximized, nothingOpen }),
    headed: panelLayout(activeId, nav) !== "full",
    edge,
    maximized,
    toggleMaximized: nothingOpen || ownLayout === "full" ? undefined : () => setMaximized(!maximized),
    hide: nothingOpen ? undefined : () => onOpenPage(NO_VIEW),
    toggleView: (id) => {
      // Nothing is behind the open view to hide it for.
      if (nothingOpen && id === activeId) return;
      onOpenPage(toggledPage(activeId, id));
    },
    showMain: () => {
      setMaximized(false);
      if (ownLayout === "full" && page !== NO_VIEW) onOpenPage(NO_VIEW);
    },
  };
};
