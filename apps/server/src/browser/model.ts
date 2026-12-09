/** The rules of a change's browser tabs, over the file's value: pure, so each is pinned without a
 * server. A rule answers the file it would write, or a refusal saying what was wrong; a rule that
 * changes nothing answers the very file it was given, which the store then does not write. */
import {
  BROWSER_TITLE_MAX,
  completeBrowserUrl,
  type BrowserTabDto,
  type BrowserUpdateRequestDto,
} from "@corvi/contracts/browser";

import type { BrowserTabsFile } from "./file.ts";

export const EMPTY_BROWSER_TABS: BrowserTabsFile = { next: 1, tabs: [] };

/** Why a rule refused: the tab it names is not there, or what it was asked is not valid. */
export type BrowserTabsRefusal = { readonly kind: "missing" | "invalid"; readonly message: string };

export type Ruled<A> =
  | ({ readonly ok: true; readonly file: BrowserTabsFile } & A)
  | { readonly ok: false; readonly refusal: BrowserTabsRefusal };

const invalid = (message: string): { ok: false; refusal: BrowserTabsRefusal } => ({
  ok: false,
  refusal: { kind: "invalid", message },
});

const missing = (id: string): { ok: false; refusal: BrowserTabsRefusal } => ({
  ok: false,
  refusal: { kind: "missing", message: `no browser tab ${id} in this change` },
});

/** A page's title as a tab keeps it: one line, capped. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, BROWSER_TITLE_MAX);

/** Open a tab at the row's end. The address is completed the way the page completes a typed one. */
export const openTab = (file: BrowserTabsFile, typed: string): Ruled<{ readonly tab: BrowserTabDto }> => {
  const address = completeBrowserUrl(typed);
  if (!address.ok) return invalid(address.reason);
  const tab: BrowserTabDto = { id: `b${file.next}`, url: address.url };
  return { ok: true, file: { next: file.next + 1, tabs: [...file.tabs, tab] }, tab };
};

/** Follow a tab's page, or name it. An empty name clears the user's back to the page's own. */
export const updateTab = (
  file: BrowserTabsFile,
  id: string,
  change: BrowserUpdateRequestDto,
): Ruled<{ readonly tab: BrowserTabDto; readonly changed: boolean }> => {
  const at = file.tabs.findIndex((tab) => tab.id === id);
  const before = file.tabs[at];
  if (before === undefined) return missing(id);
  let url = before.url;
  if (change.url !== undefined) {
    const address = completeBrowserUrl(change.url);
    if (!address.ok) return invalid(address.reason);
    url = address.url;
  }
  if (change.title !== undefined && change.title.trim().length > BROWSER_TITLE_MAX) {
    return invalid(`a tab's name is at most ${BROWSER_TITLE_MAX} characters`);
  }
  const title = change.title === undefined ? before.title : oneLine(change.title);
  const pageTitle = change.pageTitle === undefined ? before.pageTitle : oneLine(change.pageTitle);
  const tab: BrowserTabDto = {
    id: before.id,
    url,
    ...(title === undefined || title === "" ? {} : { title }),
    ...(pageTitle === undefined || pageTitle === "" ? {} : { pageTitle }),
  };
  if (tab.url === before.url && tab.title === before.title && tab.pageTitle === before.pageTitle) {
    return { ok: true, file, tab: before, changed: false };
  }
  const tabs = file.tabs.map((one, index) => (index === at ? tab : one));
  return { ok: true, file: { ...file, tabs }, tab, changed: true };
};

/** The tab at position `from` takes the place of the one at `to`. */
export const moveTab = (file: BrowserTabsFile, from: number, to: number): Ruled<object> => {
  const count = file.tabs.length;
  const inRow = (n: number): boolean => Number.isInteger(n) && n >= 0 && n < count;
  if (!inRow(from) || !inRow(to)) return invalid(`no tab at ${inRow(from) ? to : from} in a row of ${count}`);
  if (from === to) return { ok: true, file };
  const tabs = [...file.tabs];
  const [moved] = tabs.splice(from, 1);
  if (moved !== undefined) tabs.splice(to, 0, moved);
  return { ok: true, file: { ...file, tabs } };
};

/** Close a tab. Its id is not handed out again. */
export const closeTab = (file: BrowserTabsFile, id: string): Ruled<object> => {
  if (!file.tabs.some((tab) => tab.id === id)) return missing(id);
  return { ok: true, file: { ...file, tabs: file.tabs.filter((tab) => tab.id !== id) } };
};
