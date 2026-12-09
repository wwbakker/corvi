import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import type { BrowserOpenedDto, BrowserTabDto, ChangeBrowserTabsDto } from "@corvi/contracts/browser";

import type { BrowserTabsFile } from "../src/browser/file.ts";
import {
  closeTab,
  EMPTY_BROWSER_TABS,
  moveTab,
  openTab,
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

test("a tab moves within the row, and a move outside it says where", () => {
  const file = three();
  expect(accepted(moveTab(file, 2, 0)).file.tabs.map((tab) => tab.id)).toEqual(["b3", "b1", "b2"]);
  expect(accepted(moveTab(file, 0, 2)).file.tabs.map((tab) => tab.id)).toEqual(["b2", "b3", "b1"]);
  expect(accepted(moveTab(file, 1, 1)).file).toBe(file);
  expect(refusal(moveTab(file, 0, 3))).toBe("no tab at 3 in a row of 3");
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

test("the routes keep a change's tabs with the change: open, follow, rename, move, close", async () => {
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

  const moved = await call<ChangeBrowserTabsDto>("POST", "/browser/move", { from: 1, to: 0 });
  expect(moved.json.tabs.map((tab) => tab.id)).toEqual(["b2", "b1"]);

  // What was written is what the next read finds.
  expect((await call<ChangeBrowserTabsDto>("GET", "/browser")).json.tabs).toEqual([
    { id: "b2", url: "https://example.com/", title: "Example" },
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
