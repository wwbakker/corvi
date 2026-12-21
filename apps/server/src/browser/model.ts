/** The rules of a change's browser tabs, over the file's value: pure, so each is pinned without a
 * server. A rule answers the file it would write, or a refusal saying what was wrong; a rule that
 * changes nothing answers the very file it was given, which the store then does not write. */
import {
  BROWSER_TITLE_MAX,
  completeBrowserUrl,
  type BrowserPlacementDto,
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
    ...(before.after === undefined ? {} : { after: before.after }),
  };
  if (tab.url === before.url && tab.title === before.title && tab.pageTitle === before.pageTitle) {
    return { ok: true, file, tab: before, changed: false };
  }
  const tabs = file.tabs.map((one, index) => (index === at ? tab : one));
  return { ok: true, file: { ...file, tabs }, tab, changed: true };
};

/** Place tabs in the row: the listed ones in the given order, each after the window it names (see
 * `BrowserTabSchema.after`); a tab not listed, opened since the caller read the row, keeps its order
 * after them. A tab listed twice, or one that is not there, refuses the whole of it. */
export const placeTabs = (file: BrowserTabsFile, order: readonly BrowserPlacementDto[]): Ruled<object> => {
  const seen = new Set<string>();
  const placed: BrowserTabDto[] = [];
  for (const placement of order) {
    if (seen.has(placement.id)) return invalid(`browser tab ${placement.id} is placed twice`);
    seen.add(placement.id);
    const tab = file.tabs.find((one) => one.id === placement.id);
    if (tab === undefined) return missing(placement.id);
    const { after: _previous, ...rest } = tab;
    placed.push(placement.after === undefined ? rest : { ...rest, after: placement.after });
  }
  const tabs = [...placed, ...file.tabs.filter((tab) => !seen.has(tab.id))];
  const same = tabs.every((tab, index) => {
    const before = file.tabs[index];
    return before !== undefined && before.id === tab.id && before.after === tab.after;
  });
  return same ? { ok: true, file } : { ok: true, file: { ...file, tabs } };
};

/** Close a tab. Its id is not handed out again. */
export const closeTab = (file: BrowserTabsFile, id: string): Ruled<object> => {
  if (!file.tabs.some((tab) => tab.id === id)) return missing(id);
  return { ok: true, file: { ...file, tabs: file.tabs.filter((tab) => tab.id !== id) } };
};
