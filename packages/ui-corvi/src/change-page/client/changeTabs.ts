/**
 * The tabs on a change's page, and which one a URL names. Pure, so the fallback rule can be
 * pinned without a renderer: an id that is not one of the core's pages, and not a tab an
 * extension offered, is the plan — the tab a change opens on — so a stale URL still shows
 * something rather than a blank page. "Changes" is an extension tab now, so the URL follows the extension's enablement
 * rather than being core.
 */

/** A tab an extension contributes, as the server lists it for the change's workspace. */
export type ChangeTabInfo = { id: string; title: string; extension: string };

/** The core's page ids. A contributed tab may not shadow one: the core addressed it first. */
const CORE: ReadonlySet<string> = new Set(["dashboard", "plan", "workflow", "terminals", "transcripts"]);

/** The tabs the nav shows: the change's Plan first — where a change opens — then its Workflow
 * (the steps an agent follows, and where it is), then the core's Dashboard, then the extensions' tabs in load order — the review extension's
 * "Changes" among them when it is enabled. A finished change ends with its Transcripts: the
 * agent sessions kept when it was archived. A contributed id that would shadow a core page is
 * dropped. */
export const changeNav = (
  tabs: ChangeTabInfo[],
  options: { readonly finished?: boolean } = {},
): { id: string; title: string }[] => [
  { id: "plan", title: "Plan" },
  { id: "workflow", title: "Workflow" },
  { id: "dashboard", title: "Dashboard" },
  ...tabs.filter((tab) => !CORE.has(tab.id)).map(({ id, title }) => ({ id, title })),
  ...(options.finished ? [{ id: "transcripts", title: "Transcripts" }] : []),
];

/** Which page of the change the URL names: a core page, an offered tab, or — anything else,
 * including a tab that has gone, such as review on a workspace that dropped the extension — the
 * plan. */
export type ResolvedChangePage =
  | { kind: "dashboard" | "plan" | "workflow" | "terminals" | "transcripts" }
  | { kind: "tab"; tab: ChangeTabInfo };

export const resolveChangePage = (
  page: string,
  tabs: ChangeTabInfo[],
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
