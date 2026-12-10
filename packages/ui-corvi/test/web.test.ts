import { test, expect, beforeEach, afterEach } from "bun:test";
import type { Change } from "@corvi/changes/record";
import type { CheckoutSpecDto } from "@corvi/contracts/api";
import { aborted } from "../src/app-root/api.ts";
import { stateClass } from "../src/app-root/stateClass.ts";
import {
  changeNav,
  panelLayout,
  resolveChangePage,
  toggledPage,
} from "../src/change-page/client/changeTabs.ts";
import {
  clampPanelWidth,
  tooNarrowToSplit,
  PANEL_MIN,
  TERMINAL_MIN,
} from "../src/change-page/client/ChangePanel.tsx";
import { moment } from "../src/app-root/moment.ts";
import { TOP_LEVEL_ROUTES, pathOf, viewOf, type TopLevelRoute } from "../src/app-root/navigation.ts";
import { getPref, setPref } from "../src/app-root/prefs.ts";
import {
  ALL,
  DEFAULT_WORKSPACE,
  inWorkspace,
  workspaceOf,
  type Workspace,
} from "../src/workspace/client/workspaces.ts";

/** Checkout specs for `paths`: in the original folder for those in `direct`, a new one otherwise. */
const checkoutsOf = (paths: string[], direct: string[] = []): CheckoutSpecDto[] =>
  paths.map((path) => ({
    path,
    location: direct.includes(path) ? ("original" as const) : ("new" as const),
    branch: { kind: "change" as const },
  }));

/**
 * The web client's pure logic: the pieces that decide what the sidebar shows, how a state is
 * coloured, how a timestamp reads, what a preference round-trips, and how the shared API client
 * turns a response into a value or an error.
 *
 * The React hooks in workspaces.ts (useWorkspaces/usePages) are deliberately not exercised here:
 * they need a mounted renderer and an effect loop, and there is no DOM in this test run. The
 * pure functions they are built on — workspaceOf/inWorkspace — are what the filtering rules
 * actually are.
 */

/** A change with only the fields the workspace filter reads; the rest is fixture noise. */
const change = (fields: Partial<Change> = {}): Change => ({
  id: "PROJ-1",
  branch: "PROJ-1-x",
  checkouts: checkoutsOf(["/repos/example-api"]),
  createdAt: "2024-01-02T03:04:05Z",
  ...fields,
});

const client: Workspace = { id: "client", name: "Client" };
const mine: Workspace = { id: "mine", name: "Mine" };
const both: Workspace[] = [client, mine];

test("a change with no workspace belongs to the first one, which is where it was written", () => {
  expect(workspaceOf(change(), both)).toBe("client");
  // An explicit workspace wins over the first.
  expect(workspaceOf(change({ workspace: "mine" }), both)).toBe("mine");
  // With nothing configured there is still one answer: everything.
  expect(workspaceOf(change(), [])).toBe(ALL);
  // An empty id is present, not absent: `??` keeps it.
  expect(workspaceOf(change({ workspace: "" }), both)).toBe("");
});

test("the everything filter keeps every change, and a workspace keeps its own", () => {
  const untagged = change({ id: "untagged" });
  const tagged = change({ id: "tagged", workspace: "mine" });
  const changes = [untagged, tagged];

  expect(inWorkspace(changes, ALL, both)).toEqual(changes);

  // "client" is where untagged changes live, so the untagged one is included and the mine one is
  // not.
  expect(inWorkspace(changes, "client", both).map((c) => c.id)).toEqual(["untagged"]);
  expect(inWorkspace(changes, "mine", both).map((c) => c.id)).toEqual(["tagged"]);

  // A workspace that is no longer in the config still filters by the id it was written with:
  // the change itself is the source of truth, not the survivor list.
  expect(inWorkspace([change({ workspace: "gone" }), untagged], "gone", both)).toHaveLength(1);
});

test("the default workspace is the one @corvi/configuration/config defines", () => {
  expect(DEFAULT_WORKSPACE).toEqual({ id: "default", name: "Default workspace" });
  // "everything" is a filter, not a workspace: it is not one of the configured ids.
  expect(both.map((w) => w.id)).not.toContain(ALL);
});

test("a state becomes one class, lowercased with spaces as dashes", () => {
  expect(stateClass("Implementation")).toBe("state-implementation");
  expect(stateClass("Verification")).toBe("state-verification");
  expect(stateClass("Blocked")).toBe("state-blocked");
  expect(stateClass("Completed")).toBe("state-completed");
  expect(stateClass("Cancelled")).toBe("state-cancelled");
  // Absent means the default state: "Implementation".
  expect(stateClass()).toBe("state-implementation");
  expect(stateClass(undefined)).toBe("state-implementation");
  // A state an extension wrote is still a safe class name: runs of whitespace collapse to one
  // dash each, not one per character.
  expect(stateClass("Some  Weird\tState")).toBe("state-some-weird-state");
});

test("a change's page id resolves to the core, an offered tab, or the plan", () => {
  const review = { id: "review", title: "Files", extension: "review" };
  const tab = { id: "ci", title: "CI", extension: "ci" };
  const tabs = [review, tab];

  expect(resolveChangePage("dashboard", tabs)).toEqual({ kind: "dashboard" });
  expect(resolveChangePage("plan", tabs)).toEqual({ kind: "plan" });
  expect(resolveChangePage("workflow", tabs)).toEqual({ kind: "workflow" });
  expect(resolveChangePage("terminals", tabs)).toEqual({ kind: "terminals" });
  expect(resolveChangePage("ci", tabs)).toEqual({ kind: "tab", tab });
  // "Files" is an extension tab now, so it resolves through the offered list.
  expect(resolveChangePage("review", tabs)).toEqual({ kind: "tab", tab: review });

  // An id nobody offered — a stale URL, a tab the extension stopped declaring, `review` on a
  // workspace that dropped the extension — is the plan, where a change opens, so the page
  // still renders something rather than a blank page.
  expect(resolveChangePage("gone", tabs)).toEqual({ kind: "plan" });
  // A change's Subagents tab is gone; a URL that still names it is just another stale id.
  expect(resolveChangePage("subagents", tabs)).toEqual({ kind: "plan" });
  expect(resolveChangePage("gone", [])).toEqual({ kind: "plan" });
  expect(resolveChangePage("review", [])).toEqual({ kind: "plan" });
  expect(resolveChangePage("review", [tab])).toEqual({ kind: "plan" });
});

test("the change nav is the plan, the workflow, the dashboard, and then the extensions' tabs in load order", () => {
  expect(changeNav([])).toEqual([
    { id: "plan", title: "Plan", full: false },
    { id: "workflow", title: "Workflow", full: false },
    { id: "dashboard", title: "Dashboard", full: false },
  ]);
  expect(
    changeNav([
      { id: "review", title: "Files", extension: "review" },
      { id: "ci", title: "CI", extension: "ci" },
      { id: "jira", title: "Issues", extension: "jira" },
    ]),
  ).toEqual([
    { id: "plan", title: "Plan", full: false },
    { id: "workflow", title: "Workflow", full: false },
    { id: "dashboard", title: "Dashboard", full: false },
    { id: "review", title: "Files", full: false },
    { id: "ci", title: "CI", full: false },
    { id: "jira", title: "Issues", full: false },
  ]);
  // A contributed id that would shadow a core page is dropped: the core addressed it first.
  expect(
    changeNav([
      { id: "terminals", title: "Terminals again", extension: "x" },
      { id: "plan", title: "Theirs", extension: "x" },
    ]),
  ).toEqual([
    { id: "plan", title: "Plan", full: false },
    { id: "workflow", title: "Workflow", full: false },
    { id: "dashboard", title: "Dashboard", full: false },
  ]);
});

test("a timestamp reads as local date and time, zero-padded to the minute", () => {
  // Local components in, local components out: the expected value is built from the same
  // wall-clock time the formatter should read, so the assertion holds in every timezone.
  const at = (y: number, mo: number, d: number, h: number, mi: number): string =>
    moment(new Date(y, mo, d, h, mi).toISOString());

  expect(at(2024, 2, 5, 9, 7)).toBe("2024-03-05 09:07");
  // Every field single-digit is still padded, including midnight.
  expect(at(2024, 0, 2, 3, 4)).toBe("2024-01-02 03:04");
  expect(at(2024, 5, 7, 0, 0)).toBe("2024-06-07 00:00");
  // And the shape is always YYYY-MM-DD HH:MM.
  expect(at(2024, 11, 31, 23, 59)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

// The cookie jar the browser would keep. `setPref` assigns the whole cookie string, and `getPref`
// reads it back, so a single string is enough to exercise both sides.
let cookie = "";

beforeEach(() => {
  cookie = "";
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: {
      get cookie(): string {
        return cookie;
      },
      set cookie(value: string) {
        cookie = value;
      },
    },
  });
});

afterEach(() => {
  // Bun has no document of its own; removing it is how the global is left as found.
  delete (globalThis as { document?: unknown }).document;
});

test("a preference is read from among the other cookies, or is absent", () => {
  expect(getPref("corvi:workspace")).toBeNull();

  cookie = "theme=dark; corvi:workspace=mine; other=1";
  expect(getPref("corvi:workspace")).toBe("mine");
  expect(getPref("other")).toBe("1");

  // The decoded value is what was stored, not the percent-encoded form.
  cookie = "corvi:workspace=My%20Client%2Fteam";
  expect(getPref("corvi:workspace")).toBe("My Client/team");

  // A key that is a prefix of another cookie's name is not that cookie.
  cookie = "corvi:workspace2=x";
  expect(getPref("corvi:workspace")).toBeNull();
});

test("a preference is written with the attributes that survive a fresh port", () => {
  setPref("corvi:workspace", "My Client");
  expect(cookie).toBe("corvi:workspace=My%20Client; max-age=315360000; path=/; SameSite=Lax");

  // The key is written as-is, the value is encoded.
  setPref("corvi:workspace", "a/b&c=d");
  expect(cookie.startsWith("corvi:workspace=a%2Fb%26c%3Dd;")).toBe(true);
});

test("a preference written and read back is the value that was set", () => {
  setPref("corvi:workspace", "My Client / team");
  expect(getPref("corvi:workspace")).toBe("My Client / team");
});

test("only an abort is an abort", () => {
  // Fetch aborts arrive as a DOMException with the AbortError name.
  expect(aborted(new DOMException("The operation was aborted.", "AbortError"))).toBe(true);
  expect(aborted(Object.assign(new Error("cancelled"), { name: "AbortError" }))).toBe(true);

  expect(aborted(new Error("boom"))).toBe(false);
  expect(aborted({ name: "AbortError" })).toBe(false);
  expect(aborted("AbortError")).toBe(false);
  expect(aborted(undefined)).toBe(false);
});

test("a finished change's nav ends with its transcripts, and only a finished change resolves them", () => {
  expect(changeNav([{ id: "review", title: "Files", extension: "review" }], { finished: true })).toEqual([
    { id: "plan", title: "Plan", full: false },
    { id: "workflow", title: "Workflow", full: false },
    { id: "dashboard", title: "Dashboard", full: false },
    { id: "review", title: "Files", full: false },
    { id: "transcripts", title: "Transcripts", full: false },
  ]);
  expect(resolveChangePage("transcripts", [], { finished: true })).toEqual({ kind: "transcripts" });
  // An active change has no copies yet: its URL falls back like a stale tab.
  expect(resolveChangePage("transcripts", [])).toEqual({ kind: "plan" });
  // And an extension cannot claim the core's id.
  expect(changeNav([{ id: "transcripts", title: "Theirs", extension: "x" }])).toHaveLength(3);
});

test("the Workflows page's tab is in its URL, and the two pages it replaced open their tab", () => {
  expect(viewOf("/workflows/templates")).toEqual({ name: "workflows", tab: "templates" });
  expect(viewOf("/workflows/steps")).toEqual({ name: "workflows", tab: "steps" });
  expect(viewOf("/workflows/steps/")).toEqual({ name: "workflows", tab: "steps" });
  // No tab, or one it does not have, is the templates.
  expect(viewOf("/workflows")).toEqual({ name: "workflows", tab: "templates" });
  expect(viewOf("/workflows/other")).toEqual({ name: "workflows", tab: "templates" });
  expect(viewOf("/workflow-templates")).toEqual({ name: "workflows", tab: "templates" });
  expect(viewOf("/workflow-steps")).toEqual({ name: "workflows", tab: "steps" });
  expect(pathOf({ name: "workflows", tab: "templates" })).toBe("/workflows/templates");
  expect(pathOf({ name: "workflows", tab: "steps" })).toBe("/workflows/steps");
});

test("the route table reads both ways: each fixed view's path and aliases open it, and it writes its path", () => {
  const seen = new Set<string>();
  const routes: readonly TopLevelRoute[] = TOP_LEVEL_ROUTES;
  for (const route of routes) {
    expect(viewOf(route.path)).toEqual(route.view);
    expect(pathOf(route.view)).toBe(route.path);
    for (const alias of route.aliases ?? []) expect(viewOf(alias)).toEqual(route.view);
    for (const path of [route.path, ...(route.aliases ?? [])]) {
      expect(seen.has(path)).toBe(false);
      seen.add(path);
    }
  }
  // The parameterised views stay outside the table.
  expect(pathOf({ name: "change", source: "", id: "a b", page: "plan" })).toBe("/changes/a%20b");
  expect(pathOf({ name: "change", source: "ws", id: "x", page: "dashboard" })).toBe(
    "/changes/x/dashboard?source=ws",
  );
  expect(pathOf({ name: "ext-page", id: "leftovers", extension: "leftovers" })).toBe("/leftovers");
});

test("a tab that asks for the width takes the whole page; the core's views split with the terminal", () => {
  const review = { id: "review", title: "Files", extension: "review", layout: "full" as const };
  const ci = { id: "ci", title: "CI", extension: "ci" };
  const nav = changeNav([review, ci]);
  expect(nav.find((item) => item.id === "review")?.full).toBe(true);
  expect(nav.find((item) => item.id === "ci")?.full).toBe(false);
  expect(panelLayout(resolveChangePage("review", [review, ci]), nav)).toBe("full");
  expect(panelLayout(resolveChangePage("ci", [review, ci]), nav)).toBe("split");
  expect(panelLayout(resolveChangePage("dashboard", [review, ci]), nav)).toBe("split");
  expect(panelLayout(resolveChangePage("terminals", [review, ci]), nav)).toBe("none");
  // A page too narrow to split gives every view the whole page; the terminal alone stays alone.
  expect(panelLayout(resolveChangePage("dashboard", [review, ci]), nav, { narrow: true })).toBe("full");
  expect(panelLayout(resolveChangePage("terminals", [review, ci]), nav, { narrow: true })).toBe("none");
  // So does maximizing one, and a change with nothing open to show beside it.
  expect(panelLayout(resolveChangePage("plan", [review, ci]), nav, { maximized: true })).toBe("full");
  expect(panelLayout(resolveChangePage("terminals", [review, ci]), nav, { maximized: true })).toBe("none");
  expect(panelLayout(resolveChangePage("plan", [review, ci]), nav, { nothingOpen: true })).toBe("full");
});

test("a page splits only when the narrowest panel and the terminal's minimum both fit", () => {
  expect(tooNarrowToSplit(PANEL_MIN + TERMINAL_MIN)).toBe(false);
  expect(tooNarrowToSplit(PANEL_MIN + TERMINAL_MIN - 1)).toBe(true);
});

test("clicking a view opens it, and clicking the open one again hides the panel", () => {
  expect(toggledPage("terminals", "plan")).toBe("plan");
  expect(toggledPage("plan", "dashboard")).toBe("dashboard");
  expect(toggledPage("dashboard", "dashboard")).toBe("terminals");
});

test("the panel leaves the terminal its minimum, and never gets narrower than its own", () => {
  expect(clampPanelWidth(560, 1400)).toBe(560);
  expect(clampPanelWidth(1300, 1400)).toBe(1400 - TERMINAL_MIN);
  expect(clampPanelWidth(100, 1400)).toBe(PANEL_MIN);
  // A window too narrow for both keeps the panel readable: the terminal gives way.
  expect(clampPanelWidth(560, 400)).toBe(PANEL_MIN);
});
