/** The browser tabs' rules on the page: which tab shows in the terminal's place, what a page's
 * navigation says about its tab, and where each tab sits among the windows. Pure, so they are
 * pinned without a page. */
import { completeBrowserUrl, type BrowserPlacementDto, type BrowserTabDto } from "@corvi/contracts/browser";

/** The tab on screen: the one chosen, while it is still one of the change's tabs. A tab that has
 * gone — closed here, on another device or by an agent — leaves the terminal showing (undefined).
 * Until the list has been read, a choice is trusted: an unread list is not an empty one, and a
 * remembered tab must not be forgotten for a read that has not happened. */
export const shownBrowserTab = (
  chosen: string | undefined,
  tabs: readonly { readonly id: string }[],
  known: boolean,
): string | undefined =>
  chosen !== undefined && (!known || tabs.some((tab) => tab.id === chosen)) ? chosen : undefined;

/** A page's own title, or empty for a page without one: the browser then makes one up from the
 * address, and the tab's label has its own answer for that (the host). */
export const ownPageTitle = (title: string, url: string): string => {
  const bare = (text: string): string => text.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return bare(title) === bare(url) ? "" : title;
};

/** What to keep of a page that navigated. Its title always goes along, so the last page's never
 * stays on a page without one. An address a tab cannot keep (a sign-in redirect longer than the
 * limit, `about:blank`) is left out: sent along, it would have the title refused with it. */
export const navigationOf = (url: string, title: string): { url?: string; pageTitle: string } => ({
  ...(completeBrowserUrl(url).ok ? { url } : {}),
  pageTitle: ownPageTitle(title, url),
});

/** One tab of the change's row: a terminal window, or a browser tab. */
export type RowTab<W> =
  { readonly kind: "window"; readonly window: W } | { readonly kind: "browser"; readonly tab: BrowserTabDto };

/** The change's row in order: the windows in their own order, each browser tab right after the window
 * it follows. One placed before the first window leads; one at the row's end, or whose window has
 * closed, comes last. Tabs at one place keep the order of the change's list. */
export const tabRow = <W extends { readonly id: string }>(
  windows: readonly W[],
  tabs: readonly BrowserTabDto[],
): readonly RowTab<W>[] => {
  const ids = new Set(windows.map((window) => window.id));
  // Where a tab sits: before every window (null), after one, or at the end (undefined).
  const placeOf = (tab: BrowserTabDto): string | null | undefined =>
    tab.after === null ? null : tab.after !== undefined && ids.has(tab.after) ? tab.after : undefined;
  const at = (place: string | null | undefined): RowTab<W>[] =>
    tabs.filter((tab) => placeOf(tab) === place).map((tab) => ({ kind: "browser", tab }));
  return [
    ...at(null),
    ...windows.flatMap((window): RowTab<W>[] => [{ kind: "window", window }, ...at(window.id)]),
    ...at(undefined),
  ];
};

/** Where the browser tabs of a row are, as the server keeps it: each after the window before it,
 * before the first window (`null`) when none is; after the last window, at the row's end (no
 * anchor), so they stay last: a window opened later at the end lands before them. */
export const placementsOf = <W extends { readonly id: string }>(
  row: readonly RowTab<W>[],
): readonly BrowserPlacementDto[] => {
  const lastWindow = row.findLastIndex((item) => item.kind === "window");
  let before: string | null = null;
  const order: BrowserPlacementDto[] = [];
  row.forEach((item, index) => {
    if (item.kind === "window") before = item.window.id;
    else order.push(index > lastWindow ? { id: item.tab.id } : { id: item.tab.id, after: before });
  });
  return order;
};

/** Whether placing the tabs this way changes the change's list: its order, or any tab's anchor. */
export const placementsChange = (
  tabs: readonly BrowserTabDto[],
  order: readonly BrowserPlacementDto[],
): boolean =>
  order.length !== tabs.length ||
  order.some((placement, index) => {
    const tab = tabs[index];
    return tab === undefined || tab.id !== placement.id || tab.after !== placement.after;
  });
