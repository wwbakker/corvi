import { expect, test } from "bun:test";
import { BROWSER_URL_MAX } from "@corvi/contracts/browser";

import { forgetChange, seeBrowserTab, shownBrowserTabOf } from "../src/app-root/remember.ts";
import { navigationOf, shownBrowserTab } from "../src/browser/model.ts";

/**
 * Which browser tab shows in a change's terminal place, and what the page remembers of it: a tab
 * that has gone gives the terminal back, an unread list is no reason to forget a choice, and the
 * memory belongs to the change.
 */
const tabs = [{ id: "b1" }, { id: "b2" }];

test("the chosen tab shows while it is one of the change's tabs", () => {
  expect(shownBrowserTab("b2", tabs, true)).toBe("b2");
  expect(shownBrowserTab(undefined, tabs, true)).toBeUndefined();
});

test("a tab that has gone leaves the terminal showing", () => {
  // Closed on another device, or by an agent: the list no longer has it.
  expect(shownBrowserTab("b3", tabs, true)).toBeUndefined();
  expect(shownBrowserTab("b1", [], true)).toBeUndefined();
});

test("before the list is read, a remembered tab is trusted rather than forgotten", () => {
  expect(shownBrowserTab("b3", [], false)).toBe("b3");
});

test("the remembered tab is the change's own, and goes with it", () => {
  const change = "local\nPROJ-1";
  const other = "local\nPROJ-2";
  expect(shownBrowserTabOf(change)).toBeUndefined();
  seeBrowserTab(change, "b2");
  seeBrowserTab(other, "b1");
  expect(shownBrowserTabOf(change)).toBe("b2");
  // Back to the terminal forgets the tab.
  seeBrowserTab(change, undefined);
  expect(shownBrowserTabOf(change)).toBeUndefined();
  seeBrowserTab(change, "b2");
  forgetChange(change);
  expect(shownBrowserTabOf(change)).toBeUndefined();
  expect(shownBrowserTabOf(other)).toBe("b1");
});

test("a page's navigation carries its title, and one without a title clears the last page's", () => {
  const url = "http://localhost:3000/docs";
  expect(navigationOf(url, "Docs")).toEqual({ url, pageTitle: "Docs" });
  // With no title of its own a page is called by its address: not a title.
  expect(navigationOf(url, "localhost:3000/docs")).toEqual({ url, pageTitle: "" });
  expect(navigationOf("http://localhost:3000/", "localhost:3000")).toEqual({
    url: "http://localhost:3000/",
    pageTitle: "",
  });
});

test("an address a tab cannot keep does not take the title down with it", () => {
  const long = `https://login.example.com/?state=${"a".repeat(BROWSER_URL_MAX)}`;
  expect(navigationOf(long, "Sign in")).toEqual({ pageTitle: "Sign in" });
  expect(navigationOf("about:blank", "about:blank")).toEqual({ pageTitle: "" });
});
