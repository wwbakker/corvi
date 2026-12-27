/**
 * What navigating between screens remembers, but a restart forgets: which of a change's views
 * was last showing, and how far into a remembered document its reader was.
 *
 * Module state on purpose — it lives as long as the page does and is deliberately not
 * persisted. A fresh start opens a change on its Plan again and its documents at the top,
 * which is what "initially" means; within a session, coming back to a change finds it as you
 * left it.
 *
 * Documents carry their own key (`documentKey("plan", id)`), so as more of them grow a memory —
 * notes, review panes — no document reads or overwrites another's place by accident.
 * `forgetChange` drops everything remembered of a change: a created one inherits nothing an old
 * record of its id left behind, and a change that is over keeps nothing after itself.
 */
import type { StateEffect } from "@codemirror/state";
import { forgetFilesTab } from "../integrations/review/filesTabMemory.ts";
import { forgetDrafts } from "../questions/drafts.ts";

/** One remembered document: its change's id and its own name, opaque to whoever holds it. The
 * change's id comes first inside the key, so forgetting a change is one prefix. */
export type DocumentKey = string & { readonly document: "document" };

/** The key for one remembered document of a change — the plan today. */
export const documentKey = (name: string, changeId: string): DocumentKey =>
  `${changeId}\u0000${name}` as DocumentKey;

/** Change id → the last view of its own that was showing, `terminals` included (which window
 * is the server's: it keeps each change's active one). Plan until there is a memory. */
const views = new Map<string, string>();

/** Where opening this change (or project, under its own key) lands: its last view, or `home` — a
 * change's Plan — the first time. */
export const lastViewOf = (changeId: string, home = "plan"): string => views.get(changeId) ?? home;

/** Change id → the last view that was open, which hiding it does not forget: what a change with no
 * terminal and no browser tab shows in their place. */
const openedViews = new Map<string, string>();

/** The view last open there, hidden since or not; `home` when none was. */
export const lastOpenedViewOf = (changeId: string, home = "plan"): string =>
  openedViews.get(changeId) ?? home;

/** Note which view of the change is showing now; `terminals` is none. */
export const seeView = (changeId: string, page: string): void => {
  views.set(changeId, page);
  if (page !== "terminals") openedViews.set(changeId, page);
};

/** The changes whose open view is maximized over the terminal. */
const maximizedViews = new Set<string>();

/** Whether this change's open view was left maximized. */
export const maximizedOf = (changeId: string): boolean => maximizedViews.has(changeId);

/** Note whether the change's open view is maximized now. */
export const seeMaximized = (changeId: string, maximized: boolean): void => {
  if (maximized) maximizedViews.add(changeId);
  else maximizedViews.delete(changeId);
};

/** Change id → the browser tab showing in the terminal's place, by its id. Unset is the terminal:
 * the window on screen is the server's, but which tab a page looks at is this page's own. */
const browserTabs = new Map<string, string>();

/** The browser tab this change was showing, or undefined when it was showing its terminal. */
export const shownBrowserTabOf = (changeId: string): string | undefined => browserTabs.get(changeId);

/** Note which browser tab the change shows now; undefined is back to its terminal. */
export const seeBrowserTab = (changeId: string, tab: string | undefined): void => {
  if (tab === undefined) browserTabs.delete(changeId);
  else browserTabs.set(changeId, tab);
};

/** Where a reader was in a document: the line at the top of the view and how far past its top
 * the view was scrolled — the editor's own scroll snapshot (`EditorView.scrollSnapshot`), which
 * the editor applies once that line is measured. A pixel offset would not do: written into a
 * rebuilt view whose line heights are still estimates, it lands lines off, or clamps to the end
 * of a document estimated shorter than it is — and a view at its end is kept there. */
export type ScrollPlace = StateEffect<unknown>;

/** Document key → where in its document the reader was. */
const scrolls = new Map<DocumentKey, ScrollPlace>();

/** Where a remembered document was left; undefined when nothing is remembered of it yet —
 * which is not the same as "the top", and must not overwrite a reader who got there first. */
export const scrollOf = (key: DocumentKey): ScrollPlace | undefined => scrolls.get(key);

/** Note where in a remembered document the reader is now. */
export const seeScroll = (key: DocumentKey, place: ScrollPlace): void => {
  scrolls.set(key, place);
};

/** Document key → how far down its rendered view (`editor/client/MarkdownView.tsx`) the reader was,
 * in pixels. */
const readingPlaces = new Map<DocumentKey, number>();

/** Where a rendered document was left; undefined when nothing is remembered of it. */
export const readingPlaceOf = (key: DocumentKey): number | undefined => readingPlaces.get(key);

/** Note how far down a rendered document the reader is now. */
export const seeReadingPlace = (key: DocumentKey, top: number): void => {
  readingPlaces.set(key, top);
};

/** Document key → which folders of a file tree are open, by their root-relative paths. */
const folders = new Map<DocumentKey, ReadonlySet<string>>();

/** The folders left open in a remembered tree; none when nothing is remembered of it. */
export const openFoldersOf = (key: DocumentKey): ReadonlySet<string> => folders.get(key) ?? new Set();

/** Note which folders of a tree are open now. */
export const seeOpenFolders = (key: DocumentKey, open: ReadonlySet<string>): void => {
  folders.set(key, open);
};

/** The Questions page's context (its source and workspace) → the change whose card was open, or
 * null when the user closed them all. Unset until the user opens or closes one. */
const questionsOpen = new Map<string, string | null>();

/** Which change's card the Questions page had open; undefined when nothing is remembered yet,
 * which is not the same as "none open". */
export const openQuestionsCardOf = (context: string): string | null | undefined =>
  questionsOpen.has(context) ? questionsOpen.get(context) : undefined;

/** Note which change's card the Questions page has open now. */
export const seeOpenQuestionsCard = (context: string, changeId: string | null): void => {
  questionsOpen.set(context, changeId);
};

/** Forget everything remembered of a change: what an old record of this id left behind must
 * not shape the change being created in its place, and a change that is over — completed or
 * cancelled — leaves nothing running after itself. */
export const forgetChange = (changeId: string): void => {
  views.delete(changeId);
  openedViews.delete(changeId);
  maximizedViews.delete(changeId);
  browserTabs.delete(changeId);
  forgetDrafts(changeId);
  forgetFilesTab(changeId);
  for (const key of [...scrolls.keys()]) {
    if (key.startsWith(`${changeId}\u0000`)) scrolls.delete(key);
  }
  for (const key of [...readingPlaces.keys()]) {
    if (key.startsWith(`${changeId}\u0000`)) readingPlaces.delete(key);
  }
  for (const key of [...folders.keys()]) {
    if (key.startsWith(`${changeId}\u0000`)) folders.delete(key);
  }
};
