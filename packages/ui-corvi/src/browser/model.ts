/** The browser tabs' rules on the page: which tab shows in the terminal's place, and what a page's
 * navigation says about its tab. Pure, so they are pinned without a page. */
import { completeBrowserUrl } from "@corvi/contracts/browser";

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
