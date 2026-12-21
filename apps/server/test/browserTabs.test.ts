import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import type { BrowserOpenedDto, BrowserTabDto, ChangeBrowserTabsDto } from "@corvi/contracts/browser";

import type { BrowserTabsFile } from "../src/browser/file.ts";
import {
  closeTab,
  EMPTY_BROWSER_TABS,
  openTab,
  placeTabs,
  updateTab,
  type Ruled,
} from "../src/browser/model.ts";
import { startTestServer, stopTestServer, testTempDir } from "./helpers.ts";

/**
 * A change's browser tabs: the rules over the file (`../src/browser/model.ts`) and the routes over
 * a running server, which keep them in the change's directory for every page and agent to read.
 */

const accepted = <A>(ruled: Ruled<A>): { readonly file: BrowserTabsFile } & A => {
  if (!ruled.ok) throw new Error(`refused: ${ruled.refusal.message}`);
  return ruled;
};

const refusal = <A>(ruled: Ruled<A>): string => (ruled.ok ? "(accepted)" : ruled.refusal.message);

const three = (): BrowserTabsFile => {
  const one = accepted(openTab(EMPTY_BROWSER_TABS, "localhost:3000")).file;
  const two = accepted(openTab(one, "https://example.com/a")).file;
  return accepted(openTab(two, "example.com/b")).file;
};

test("a tab opens at the row's end, its address completed, with an id never handed out again", () => {
  const file = three();
  expect(file.tabs.map((tab) => [tab.id, tab.url])).toEqual([
    ["b1", "http://localhost:3000/"],
    ["b2", "https://example.com/a"],
    ["b3", "https://example.com/b"],
  ]);
  const closed = accepted(closeTab(file, "b3")).file;
  expect(accepted(openTab(closed, "example.com/c")).tab.id).toBe("b4");
  expect(refusal(openTab(file, "file:///etc/passwd"))).toContain("only http and https");
});

test("a tab follows its page, and a report of where it already is changes nothing", () => {
  const file = three();
  const moved = accepted(
    updateTab(file, "b1", { url: "http://localhost:3000/next", pageTitle: " The\n next  page " }),
  );
  expect(moved.changed).toBe(true);
  expect(moved.tab).toEqual({ id: "b1", url: "http://localhost:3000/next", pageTitle: "The next page" });
  const again = accepted(
    updateTab(moved.file, "b1", { url: "http://localhost:3000/next", pageTitle: "The next page" }),
  );
  expect(again.changed).toBe(false);
  // Unchanged is the very file it was given: the store writes nothing and announces nothing.
  expect(again.file).toBe(moved.file);
  expect(refusal(updateTab(file, "b1", { url: "javascript:alert(1)" }))).toContain("only http and https");
  expect(refusal(updateTab(file, "b9", { pageTitle: "x" }))).toBe("no browser tab b9 in this change");
});

test("a user's name wins until it is cleared, which leaves the page's own title", () => {
  const titled = accepted(updateTab(three(), "b2", { pageTitle: "Example" })).file;
  const named = accepted(updateTab(titled, "b2", { title: "Docs" }));
  expect(named.tab).toMatchObject({ title: "Docs", pageTitle: "Example" });
  const cleared = accepted(updateTab(named.file, "b2", { title: "" }));
  expect(cleared.tab.title).toBeUndefined();
  expect(cleared.tab.pageTitle).toBe("Example");
  expect(refusal(updateTab(titled, "b2", { title: "x".repeat(121) }))).toContain("at most 120");
});

test("tabs are placed among the windows, in order, and an unlisted tab keeps its place after them", () => {
  const file = three();
  const placed = accepted(
    placeTabs(file, [
      { id: "b3", after: null },
      { id: "b1", after: "w2" },
    ]),
  ).file;
  expect(placed.tabs.map((tab) => [tab.id, tab.after])).toEqual([
    ["b3", null],
    ["b1", "w2"],
    ["b2", undefined],
  ]);
  // Placed back at the row's end, a tab carries no anchor at all.
  const ended = accepted(placeTabs(placed, [{ id: "b1" }])).file;
  expect(ended.tabs.find((tab) => tab.id === "b1")).not.toHaveProperty("after");
  // Nothing to change answers the file it was given: the store writes nothing.
  expect(accepted(placeTabs(placed, [{ id: "b3", after: null }])).file).toBe(placed);
  expect(accepted(placeTabs(file, [])).file).toBe(file);
  // An anchor survives the page following a navigation.
  expect(accepted(updateTab(placed, "b1", { pageTitle: "Next" })).tab.after).toBe("w2");
  expect(refusal(placeTabs(file, [{ id: "b9" }]))).toBe("no browser tab b9 in this change");
  expect(refusal(placeTabs(file, [{ id: "b1" }, { id: "b1", after: null }]))).toBe(
    "browser tab b1 is placed twice",
  );
  expect(refusal(closeTab(file, "b9"))).toBe("no browser tab b9 in this change");
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

beforeAll(async () => {
  tmp = await testTempDir("browser-tabs");
  ({ server, url } = await startTestServer(tmp));
});

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

const call = async <T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: T }> => {
  const response = await fetch(`${url}/api/changes/BROWSER-1${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, json: (await response.json()) as T };
};

test("the routes keep a change's tabs with the change: open, follow, rename, place, close", async () => {
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "BROWSER-1", state: "Ideation" }),
  });
  expect(created.status).toBe(201);

  // A change that never opened one has none.
  expect((await call<ChangeBrowserTabsDto>("GET", "/browser")).json.tabs).toEqual([]);

  const first = await call<BrowserOpenedDto>("POST", "/browser", { url: "localhost:3000" });
  expect(first.status).toBe(201);
  expect(first.json.tab).toEqual({ id: "b1", url: "http://localhost:3000/" });
  await call<BrowserOpenedDto>("POST", "/browser", { url: "https://example.com/" });

  const followed = await call<BrowserTabDto>("PATCH", "/browser/b1", {
    url: "localhost:3000/next",
    pageTitle: "Next",
  });
  expect(followed.json).toEqual({ id: "b1", url: "http://localhost:3000/next", pageTitle: "Next" });
  await call<BrowserTabDto>("PATCH", "/browser/b2", { title: "Example" });

  const placed = await call<ChangeBrowserTabsDto>("POST", "/browser/place", {
    order: [{ id: "b2", after: "@1" }],
  });
  expect(placed.json.tabs.map((tab) => tab.id)).toEqual(["b2", "b1"]);
  expect((await call("POST", "/browser/place", { order: [{ id: "b9" }] })).status).toBe(404);

  // What was written is what the next read finds.
  expect((await call<ChangeBrowserTabsDto>("GET", "/browser")).json.tabs).toEqual([
    { id: "b2", url: "https://example.com/", title: "Example", after: "@1" },
    { id: "b1", url: "http://localhost:3000/next", pageTitle: "Next" },
  ]);

  expect((await call<ChangeBrowserTabsDto>("DELETE", "/browser/b2")).json.tabs.map((tab) => tab.id)).toEqual([
    "b1",
  ]);

  // Refusals are the caller's to fix (400) or a tab that is not there (404).
  expect((await call("POST", "/browser", { url: "file:///etc/passwd" })).status).toBe(400);
  expect((await call("PATCH", "/browser/b2", { title: "gone" })).status).toBe(404);
  expect((await call("DELETE", "/browser/b2")).status).toBe(404);
});
