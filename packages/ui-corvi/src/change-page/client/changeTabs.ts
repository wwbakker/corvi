/**
 * The views on a change's page, and which one a URL names. Pure, so the fallback rule can be
 * pinned without a renderer: an id that is not one of the core's pages, and not a tab an
 * extension offered, is the plan — the view a change opens on — so a stale URL still shows
 * something rather than a blank page. "Files" is an extension tab now, so the URL follows the
 * extension's enablement rather than being core.
 *
 * The terminal is not one of the views: it is always there, and `terminals` is the page with no
 * view open beside it.
 */
import type { ChangeViewLayout } from "@corvi/contracts/integration";

/** A tab an extension contributes, as the server lists it for the change's workspace. */
export type ChangeTabInfo = { id: string; title: string; extension: string; layout?: ChangeViewLayout };

/** One view in the strip, a change's or a project's: where it goes, what it is called, and whether
 * it takes the whole page (the terminal hidden while it shows) or the panel beside the terminal. */
export type ViewNavItem = { readonly id: string; readonly title: string; readonly full: boolean };

/** The page with no view open: the terminal alone. */
export const NO_VIEW = "terminals";

/** The core's page ids. A contributed tab may not shadow one: the core addressed it first. */
const CORE: ReadonlySet<string> = new Set(["dashboard", "plan", "workflow", "terminals", "transcripts"]);

/** The views the strip shows: the change's Plan first — where a change opens — then its Workflow
 * (the steps an agent follows, and where it is), then the core's Dashboard, then the extensions'
 * tabs in load order — the review extension's "Files" among them when it is enabled. A finished
 * change ends with its Transcripts: the agent sessions kept when it was archived. A contributed id
 * that would shadow a core page is dropped. The core's views all split with the terminal; a tab
 * takes the whole page when its extension says it needs the width. */
export const changeNav = (
  tabs: readonly ChangeTabInfo[],
  options: { readonly finished?: boolean } = {},
): ViewNavItem[] => [
  { id: "plan", title: "Plan", full: false },
  { id: "workflow", title: "Workflow", full: false },
  { id: "dashboard", title: "Dashboard", full: false },
  ...tabs
    .filter((tab) => !CORE.has(tab.id))
    .map(({ id, title, layout }) => ({ id, title, full: layout === "full" })),
  ...(options.finished ? [{ id: "transcripts", title: "Transcripts", full: false }] : []),
];

/** Which page of the change the URL names: a core page, an offered tab, or — anything else,
 * including a tab that has gone, such as review on a workspace that dropped the extension — the
 * plan. */
export type ResolvedChangePage =
  | { kind: "dashboard" | "plan" | "workflow" | "terminals" | "transcripts" }
  | { kind: "tab"; tab: ChangeTabInfo };

export const resolveChangePage = (
  page: string,
  tabs: readonly ChangeTabInfo[],
  options: { readonly finished?: boolean } = {},
): ResolvedChangePage => {
  if (page === "dashboard" || page === "plan" || page === "workflow" || page === "terminals") {
    return { kind: page };
  }
  // Only a finished change has transcripts kept; an active one's URL falls back like a stale tab.
  if (page === "transcripts" && options.finished) return { kind: "transcripts" };
  const tab = tabs.find((t) => t.id === page);
  return tab ? { kind: "tab", tab } : { kind: "plan" };
};

/** The view a resolved page is, by its id in the strip. */
export const viewIdOf = (page: ResolvedChangePage): string => (page.kind === "tab" ? page.tab.id : page.kind);

/** The page a click on a view's button opens: that view, or — when it is the one already open —
 * none, which hides the panel and leaves the terminal. */
export const toggledPage = (current: string, clicked: string): string =>
  current === clicked ? NO_VIEW : clicked;

/** How the open view sits on the page: `none` (the terminal alone), `split` (the panel beside the
 * terminal) or `full` (the view alone, the terminal hidden) — for a view that needs the width, and
 * for every view when it is maximized, when the page is too narrow to split, or when the change has
 * nothing open to show beside it. */
export type PanelLayout = "none" | ChangeViewLayout;

export const panelLayout = (
  /** The open view's id; `NO_VIEW` for none. */
  shown: string,
  nav: readonly ViewNavItem[],
  options: {
    /** Too narrow for a panel beside the terminal. */
    readonly narrow?: boolean;
    /** The user gave the open view the page. */
    readonly maximized?: boolean;
    /** The change has no terminal window and no browser tab. */
    readonly nothingOpen?: boolean;
  } = {},
): PanelLayout => {
  if (shown === NO_VIEW) return "none";
  if (options.narrow || options.maximized || options.nothingOpen) return "full";
  return nav.find((item) => item.id === shown)?.full === true ? "full" : "split";
};
