import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { BrowserOpenedDto, BrowserTabDto } from "@corvi/contracts/browser";
import type { LinkClick } from "@corvi/contracts/config";
import { until } from "@corvi/test-support/wait";
import { CHANGE, settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeRequest } from "./page/server.ts";

/**
 * Web links in Corvi's own pages: a left click does what Settings → Window says (a Corvi tab of the
 * change on screen, the system's browser, or nothing), and a right click offers both. The terminal's
 * links are the pane's own tests (packages/ui-terminal/test/pane.test.ts).
 */
const { usable, open, fake } = await usePageHarness("page-links");

const LINK = "https://example.com/pull/7";
const tabsPath = `/api/changes/${CHANGE.id}/browser`;

/** Settings that say what a page link click does. */
const withPageClick = (click: LinkClick): typeof settings => ({
  ...settings,
  effective: { ...settings.effective, pageLinkClick: click },
});

/** A change page that records the tabs asked for and what it opens in a window, with a link on it. */
const openWithLink = async (
  click: LinkClick,
): Promise<{ page: Page; opened: FakeRequest[]; windows: () => Promise<string[]> }> => {
  const opened: FakeRequest[] = [];
  const page = await open(`/changes/${CHANGE.id}`, {
    answers: { "/api/settings": withPageClick(click) },
    handle: (request) => {
      if (request.method !== "POST" || request.path !== tabsPath) return undefined;
      opened.push(request);
      const tab: BrowserTabDto = { id: "b1", url: LINK, title: "PR 7" };
      return Response.json({ tab, tabs: [tab] } satisfies BrowserOpenedDto, { status: 201 });
    },
  });
  await page.locator(".window-tab").first().waitFor();
  // The settings are read as the app starts: wait for that read to have been answered.
  await until(async () => fake().requests.some((request) => request.path === "/api/settings"), true);
  await page.evaluate((href) => {
    (window as unknown as { __opened: string[] }).__opened = [];
    window.open = ((url: string) => {
      (window as unknown as { __opened: string[] }).__opened.push(url);
      return null;
    }) as typeof window.open;
    // A link as a page draws one: a new tab, no referrer.
    const link = document.createElement("a");
    link.id = "probe-link";
    link.href = href;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = "the pull request";
    link.style.cssText = "position:fixed;left:200px;top:200px;z-index:100";
    document.body.append(link);
  }, LINK);
  const windows = (): Promise<string[]> =>
    page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
  return { page, opened, windows };
};

test.skipIf(!usable)("a link clicked on a change page opens in a Corvi tab of that change", async () => {
  const { page, opened, windows } = await openWithLink("tab");
  await page.locator("#probe-link").click();
  await until(async () => opened.length, 1);
  expect(opened[0]!.body).toEqual({ url: LINK });
  const tab = page.locator('.window-tab[data-browser-id="b1"]');
  await tab.waitFor();
  expect(await tab.getAttribute("class")).toContain("current");
  expect(await windows()).toEqual([]);
});

test.skipIf(!usable)("set to the browser, a click opens the link there and no tab", async () => {
  const { page, opened, windows } = await openWithLink("external");
  await page.locator("#probe-link").click();
  await until(async () => (await windows())[0], LINK);
  expect(opened).toEqual([]);
});

test.skipIf(!usable)("set to nothing, a click opens nothing", async () => {
  const { page, opened, windows } = await openWithLink("none");
  const before = page.url();
  await page.locator("#probe-link").click();
  // A beat for anything a click would have started.
  await page.waitForTimeout(300);
  expect(opened).toEqual([]);
  expect(await windows()).toEqual([]);
  expect(page.url()).toBe(before);
});

test.skipIf(!usable)(
  "a right click on a link offers a Corvi tab and the browser, whatever a click does",
  async () => {
    const { page, opened, windows } = await openWithLink("none");
    await page.locator("#probe-link").click({ button: "right" });
    const menu = page.locator(".link-menu");
    await menu.waitFor();
    expect(await menu.getByRole("menuitem").allInnerTexts()).toEqual([
      "Open in Corvi tab",
      "Open in external browser",
      "Copy link",
    ]);
    await menu.getByRole("menuitem", { name: "Open in external browser" }).click();
    await until(async () => (await windows())[0], LINK);
    expect(await menu.count()).toBe(0);

    await page.locator("#probe-link").click({ button: "right" });
    await page.locator(".link-menu").getByRole("menuitem", { name: "Open in Corvi tab" }).click();
    await until(async () => opened.length, 1);
    expect(opened[0]!.body).toEqual({ url: LINK });
  },
);

test.skipIf(!usable)("away from a change, a link meant for a tab opens in the browser", async () => {
  const page = await open("/", { answers: { "/api/settings": withPageClick("tab") } });
  await until(async () => fake().requests.some((request) => request.path === "/api/settings"), true);
  await page.evaluate((href) => {
    (window as unknown as { __opened: string[] }).__opened = [];
    window.open = ((url: string) => {
      (window as unknown as { __opened: string[] }).__opened.push(url);
      return null;
    }) as typeof window.open;
    const link = document.createElement("a");
    link.id = "probe-link";
    link.href = href;
    link.textContent = "the pull request";
    link.style.cssText = "position:fixed;left:200px;top:200px;z-index:100";
    document.body.append(link);
  }, LINK);
  await page.locator("#probe-link").click();
  await until(
    async () => (await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened))[0],
    LINK,
  );
  // No tab is offered where there is no change to hold it.
  await page.locator("#probe-link").click({ button: "right" });
  expect(await page.locator(".link-menu").getByRole("menuitem").allInnerTexts()).toEqual([
    "Open in external browser",
    "Copy link",
  ]);
});

test.skipIf(!usable)(
  "Settings → Window says what a link click does, in a terminal and in pages",
  async () => {
    const page = await open("/settings", {
      // The save answers with what it wrote, as the server does.
      handle: (request) =>
        request.method === "PUT" && request.path === "/api/settings" ? settings : undefined,
    });
    await page.waitForSelector(".settings-tree");
    await page.locator(".settings-tree").getByRole("button", { name: "Window", exact: true }).click();
    const terminal = page.getByLabel("Clicking a link in a terminal");
    const pages = page.getByLabel("Clicking a link in Corvi's pages");
    // Nothing set: the default, which is a Corvi tab.
    expect(await terminal.inputValue()).toBe("");
    expect(await terminal.locator("option").allInnerTexts()).toEqual([
      "Default (open in a corvi tab)",
      "Open in a Corvi tab",
      "Open in your browser",
      "Do nothing",
    ]);
    await terminal.selectOption("none");
    await pages.selectOption("external");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => fake().requests.some((request) => request.method === "PUT"), true);
    const saved = fake().requests.find((request) => request.method === "PUT")!.body as Record<
      string,
      unknown
    >;
    expect(saved.terminalLinkClick).toBe("none");
    expect(saved.pageLinkClick).toBe("external");
  },
);
