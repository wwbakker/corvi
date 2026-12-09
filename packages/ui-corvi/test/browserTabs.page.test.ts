import { afterAll, expect, test } from "bun:test";
import type { BrowserOpenedDto, BrowserTabDto } from "@corvi/contracts/browser";
import { until } from "@corvi/test-support/wait";
import { CHANGE, WINDOW, WINDOWS } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeRequest } from "./page/server.ts";

/**
 * A change's browser tabs on its page: a web page opened from the "+" dialog shows in the
 * terminal's place and is picked from the same row as the windows; one an agent opens arrives
 * without taking the screen; a tab's menu closes it. In a browser (no app host) the page is framed.
 * The rules and the file behind the routes are the server's (`apps/server/test/browserTabs.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("browser-tabs");

// A page of its own to frame: not the fake's origin, which the pane refuses to frame as Corvi's own.
const site = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () =>
    new Response("<!doctype html><title>Hello page</title><h1>hello from the dev server</h1>", {
      headers: { "content-type": "text/html" },
    }),
});
afterAll(() => site.stop(true));
const siteUrl = `http://127.0.0.1:${site.port}/`;

const tabsPath = `/api/changes/${CHANGE.id}/browser`;

test.skipIf(!usable)(
  "a web page opened from + shows in the terminal's place, and a window tab gives the terminal back",
  async () => {
    const opened: FakeRequest[] = [];
    const page = await open(`/changes/${CHANGE.id}`, {
      handle: (request) => {
        // Choosing the window tab again: the terminal answers with its windows.
        if (request.method === "POST" && request.path === `/api/changes/${CHANGE.id}/terminal/windows`) {
          return WINDOWS;
        }
        if (request.method !== "POST" || request.path !== tabsPath) return undefined;
        opened.push(request);
        const tab: BrowserTabDto = { id: "b1", url: siteUrl };
        return Response.json({ tab, tabs: [tab] } satisfies BrowserOpenedDto, { status: 201 });
      },
    });
    await page.getByRole("button", { name: "new terminal" }).click();
    await page.getByRole("radio", { name: /Web page/ }).click();
    // The address takes the keyboard once the choice is made; Enter opens it.
    await page.getByLabel("web page address").fill(`127.0.0.1:${site.port}`);
    await page.getByLabel("web page address").press("Enter");

    await until(async () => opened.length, 1);
    // Typed without a scheme, a local address is sent as http.
    expect(opened[0]!.body).toEqual({ url: siteUrl });

    const tab = page.locator('.window-tab[data-browser-id="b1"]');
    await tab.waitFor();
    expect(await tab.getAttribute("class")).toContain("current");
    expect(await tab.textContent()).toContain("127.0.0.1");
    // The page is framed where the terminal was, and the terminal is set aside.
    const frame = page.frameLocator(".browser-pane:not(.offstage) iframe.browser-frame");
    await frame.getByText("hello from the dev server").waitFor();
    expect(await page.locator(".terminal-host").isHidden()).toBe(true);
    expect(await page.getByLabel("address", { exact: true }).inputValue()).toBe(siteUrl);

    // The window's tab is the terminal again; the page stays loaded, out of sight.
    await page.locator(`.window-tab[data-window-id="${WINDOW.id}"]`).click();
    await until(() => page.locator(".terminal-host").isVisible(), true);
    expect(await tab.getAttribute("class")).not.toContain("current");
    expect(await page.locator(".browser-pane.offstage").count()).toBe(1);
  },
);

test.skipIf(!usable)("a tab an agent opens arrives in the row without taking the screen", async () => {
  const page = await open(`/changes/${CHANGE.id}`);
  await page.locator(`.window-tab[data-window-id="${WINDOW.id}"]`).waitFor();
  expect(await page.locator(".window-tab.browser-tab").count()).toBe(0);

  // The server says `browser`; the page reads the tabs again and finds the agent's.
  const agentTab: BrowserTabDto = { id: "b4", url: "https://example.com/pr/1", pageTitle: "Pull request 1" };
  fake().override({ answers: { [tabsPath]: { tabs: [agentTab] } } });
  fake().push("browser");
  const tab = page.locator('.window-tab[data-browser-id="b4"]');
  await tab.waitFor();
  expect(await tab.textContent()).toContain("Pull request 1");
  expect(await tab.getAttribute("class")).not.toContain("current");
  // Nothing was framed: a tab never shown loads nothing.
  expect(await page.locator(".browser-pane").count()).toBe(0);
  expect(await page.locator(".terminal-host").isVisible()).toBe(true);
});

test.skipIf(!usable)("a browser tab's menu closes it", async () => {
  const closed: FakeRequest[] = [];
  const tab: BrowserTabDto = { id: "b2", url: siteUrl, title: "Dev server" };
  const page = await open(`/changes/${CHANGE.id}`, {
    answers: { [tabsPath]: { tabs: [tab] } },
    handle: (request) => {
      if (request.method !== "DELETE" || request.path !== `${tabsPath}/b2`) return undefined;
      closed.push(request);
      return { tabs: [] };
    },
  });
  const row = page.locator('.window-tab[data-browser-id="b2"]');
  await row.waitFor();
  expect(await row.textContent()).toContain("Dev server");
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close" }).click();
  await until(async () => closed.length, 1);
  await until(() => row.count(), 0);
});

test.skipIf(!usable)(
  "picking the window from the navigation column gives the terminal back, even the active one",
  async () => {
    const tab: BrowserTabDto = { id: "b2", url: siteUrl, title: "Dev server" };
    const page = await open(`/changes/${CHANGE.id}`, {
      answers: { [tabsPath]: { tabs: [tab] } },
      handle: (request) =>
        request.method === "POST" && request.path === `/api/changes/${CHANGE.id}/terminal/windows`
          ? WINDOWS
          : undefined,
    });
    await page.locator('.window-tab[data-browser-id="b2"]').click();
    await until(() => page.locator(".terminal-host").isHidden(), true);
    // The column's way into the change's window: the window already active on the server.
    await page.locator(`.activity[data-window-id="${WINDOW.id}"]`).first().click();
    await until(() => page.locator(".terminal-host").isVisible(), true);
    expect(await page.locator('.window-tab[data-browser-id="b2"]').getAttribute("class")).not.toContain(
      "current",
    );
    // The page stays loaded out of sight, never through display: none.
    expect(await page.locator(".browser-host.offstage").count()).toBe(1);
    expect(
      await page.locator(".browser-host").evaluate((element) => getComputedStyle(element).display),
    ).not.toBe("none");
  },
);

test.skipIf(!usable)(
  "under a full-page view a tab's page stays laid out out of sight, and only the terminal is set aside",
  async () => {
    const tab: BrowserTabDto = { id: "b2", url: siteUrl, title: "Dev server" };
    // Too narrow to split: every view takes the whole page.
    const page = await open(
      `/changes/${CHANGE.id}`,
      { answers: { [tabsPath]: { tabs: [tab] } } },
      { viewport: { width: 480, height: 800 } },
    );
    await page.locator('.window-tab[data-browser-id="b2"]').click();
    await page
      .frameLocator(".browser-pane iframe.browser-frame")
      .getByText("hello from the dev server")
      .waitFor();
    await page.locator(".tool-tab", { hasText: "Plan" }).click();
    await page.locator(".change-body.panel-full .change-panel").waitFor();

    const main = page.locator(".change-main");
    expect(await main.getAttribute("hidden")).not.toBeNull();
    const display = (selector: string): Promise<string> =>
      page.locator(selector).evaluate((element) => getComputedStyle(element).display);
    // The side is laid out (a webview would drop its surface under display: none), out of sight…
    expect(await display(".change-main")).not.toBe("none");
    expect(await main.evaluate((element) => getComputedStyle(element).visibility)).toBe("hidden");
    expect(await display(".browser-host")).not.toBe("none");
    // …while the terminal in it is set aside as before, so its pty is not resized to the page.
    expect(await display(".terminal-host")).toBe("none");
  },
);

test.skipIf(!usable)(
  "a tab's menu opens at the pointer, also under a theme whose surfaces blur",
  async () => {
    const tab: BrowserTabDto = { id: "b2", url: siteUrl, pageTitle: "Hello page" };
    const page = await open(
      `/changes/${CHANGE.id}`,
      { answers: { [tabsPath]: { tabs: [tab] } } },
      { viewport: { width: 1280, height: 800 } },
    );
    // Dusk blurs the page's chrome, which then places a fixed child from its own corner: a
    // navigation column away from the pointer.
    await page.evaluate(() => (document.documentElement.dataset.theme = "dusk"));
    for (const selector of [`[data-window-id="${WINDOW.id}"]`, '[data-browser-id="b2"]']) {
      const box = (await page.locator(`.window-tab${selector}`).boundingBox())!;
      const at = { x: Math.round(box.x + 12), y: Math.round(box.y + 12) };
      // Beside the column: where the two corners differ.
      expect(at.x).toBeGreaterThan(150);
      await page.mouse.click(at.x, at.y, { button: "right" });
      const menu = page.locator(".window-menu");
      await menu.waitFor();
      const shown = (await menu.boundingBox())!;
      expect({ x: Math.round(shown.x), y: Math.round(shown.y) }).toEqual(at);
      await page.keyboard.press("Escape");
      await until(() => menu.count(), 0);
    }
  },
);

test.skipIf(!usable)("a tab is called by its page's title, whole in the tooltip", async () => {
  const pageTitle = "A pull request with a title much longer than a tab in the row has room for";
  const tab: BrowserTabDto = { id: "b2", url: siteUrl, pageTitle };
  const page = await open(`/changes/${CHANGE.id}`, { answers: { [tabsPath]: { tabs: [tab] } } });
  const shown = page.locator('.window-tab[data-browser-id="b2"]');
  expect(await shown.locator(".label").textContent()).toBe(pageTitle);
  expect(await shown.getAttribute("title")).toBe(`${pageTitle}\n${siteUrl}`);
});
