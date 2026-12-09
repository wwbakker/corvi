/** Which of a change's browser tabs shows in the terminal's place. Pure, so the rule is pinned
 * without a page. */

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
