import { test, expect, beforeAll, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { type Browser, type Page } from "playwright";
import { type ThemeId } from "../../../packages/ui-corvi/src/domain/theme.ts";
import {
  closePages,
  openBrowser,
  openFirstWindow,
  startTestServer,
  stopTestServer,
  testTempDir,
  withPage,
} from "../helpers.ts";

/**
 * The themes in the app's own page: `index.html` puts the stored theme on the page before the
 * bundle runs, and a real terminal (xterm, which holds resolved colours) follows a live switch.
 * Everything else about themes is the UI's page test (`packages/ui-corvi/test/theme.page.test.ts`).
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

/** The cookie the page keeps the choice in (`packages/ui-corvi/src/app-root/prefs.ts`). */
const THEME_COOKIE = "corvi:theme";

const chooseByCookie = (page: Page, theme: ThemeId): Promise<void> =>
  page
    .context()
    .addCookies([{ name: THEME_COOKIE, value: theme, url }])
    .then(() => undefined);

/** Switch the page the way a theme switch does: the cookie this device keeps, and the attribute
 * every rule and reader follows. `chooseTheme` does the same two things in the app. */
const switchOnScreen = (page: Page, theme: ThemeId): Promise<void> =>
  page
    .evaluate((wanted) => {
      document.cookie = `corvi:theme=${wanted}; path=/; SameSite=Lax`;
      document.documentElement.dataset.theme = wanted;
    }, theme)
    .then(() => onScreen(page, theme));

const onScreen = (page: Page, theme: ThemeId): Promise<void> =>
  page
    .waitForFunction((wanted) => document.documentElement.dataset.theme === wanted, theme)
    .then(() => undefined);

/** A token's value as the sheet declared it (a hex, a colour-mix, a var reference). */
const rawToken = (page: Page, name: string): Promise<string> =>
  page.evaluate((token) => {
    return getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  }, name);

beforeAll(async () => {
  tmp = await testTempDir("theme-page");
  ({ server, url } = await startTestServer(tmp));
  // A change with a terminal: created as an idea (a change needs repositories), then moved on.
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "PROJ-2", title: "A change", state: "Ideation", plan: "# The plan\n" }),
  });
  expect(created.status).toBe(201);
  const started = await fetch(`${url}/api/changes/PROJ-2`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: "Implementation" }),
  });
  expect(started.status).toBe(200);
});

afterAll(async () => {
  await closePages(browser, "theme");
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test.skipIf(!usable)(
  "the stored theme is on the page before the bundle runs",
  async () => {
    // The attribute is set by index.html's own script, ahead of the module bundle: a device on
    // Raven never paints a frame of Dusk, even before React exists.
    await withPage(browser, async (page) => {
      await chooseByCookie(page, "raven");
      await page.route("**/app.js", (route) => route.abort());
      await page.goto(url, { waitUntil: "domcontentloaded" });
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("raven");
      // Nothing of the app rendered: this is the frame the browser would have painted.
      expect(await page.locator(".sidebar").count()).toBe(0);
      expect(await rawToken(page, "--bg")).not.toBe("");
      expect(await page.locator('meta[name="theme-color"]').getAttribute("content")).toBe(
        await rawToken(page, "--bg"),
      );
    });
  },
  60_000,
);

test.skipIf(!usable)(
  "an open terminal follows a live theme switch",
  async () => {
    await withPage(browser, async (page) => {
      await chooseByCookie(page, "dusk");
      await page.goto(`${url}/changes/PROJ-2/terminals`, { waitUntil: "domcontentloaded" });
      // A window is opened, not implied: the change starts with none.
      await openFirstWindow(page);
      await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 20_000 });
      await page.waitForFunction(
        () =>
          (document.querySelector(".terminal-screen") as unknown as { corviTerminal?: unknown })
            .corviTerminal !== undefined,
      );

      const background = (): Promise<string | undefined> =>
        page.evaluate(() => {
          const terminal = (
            document.querySelector(".terminal-screen") as unknown as {
              corviTerminal?: { options: { theme?: { background?: string } } };
            }
          ).corviTerminal;
          return terminal?.options.theme?.background;
        });

      // Created under Dusk, xterm resolved the well when it was built.
      const before = await background();
      expect(before).toBe(await rawToken(page, "--well"));

      // The theme changes under the open terminal: the attribute is the switch, and xterm is the
      // reader that holds a resolved colour rather than following CSS.
      await switchOnScreen(page, "raven");
      await page.waitForFunction((previous) => {
        const terminal = (
          document.querySelector(".terminal-screen") as unknown as {
            corviTerminal?: { options: { theme?: { background?: string } } };
          }
        ).corviTerminal;
        return terminal?.options.theme?.background !== previous;
      }, before);
      const after = await background();
      expect(after).toBe(await rawToken(page, "--well"));
      expect(after).not.toBe(before);
    });
  },
  60_000,
);
