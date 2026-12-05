import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { browserAvailable, closePages, launchBrowser, watchPage } from "@corvi/test-support/browser";
import { testTempDir } from "@corvi/test-support/temp";
import { budget } from "@corvi/test-support/wait";
import { CHANGE, TERMINAL_URL, WINDOW, startFakeCorvi, type FakeCorvi } from "./page/server.ts";

/**
 * The Corvi UI through a real browser, on its own test page: the whole UI with a stub in its
 * terminal slot (`test/page/main.tsx`), against a small fake of the API (`test/page/server.ts`), and
 * no Corvi server. What the UI hands the terminal it composes, and that the change page reaches
 * it. The app's own page tests, against the real server and with the real terminal, are
 * `test/e2e/`.
 *
 * Skipped where the browser is missing.
 */

const usable = await browserAvailable();
let browser: Browser | undefined;
let tmp: string | undefined;
let fake: FakeCorvi;

/** Build the test page: the UI with its stub terminal, and the UI's stylesheet. */
const buildPage = async (out: string): Promise<void> => {
  for (const [entry, naming] of [
    [fileURLToPath(new URL("./page/main.tsx", import.meta.url)), "page.js"],
    [fileURLToPath(new URL("../src/app-root/styles.css", import.meta.url)), "page.css"],
  ] as const) {
    const built = await Bun.build({
      entrypoints: [entry],
      outdir: out,
      target: "browser",
      naming,
      // The stylesheet's fonts are the app's files to serve; the page renders without them.
      external: ["/fonts/*"],
    });
    if (!built.success) throw new AggregateError(built.logs, `the test page did not build (${entry})`);
  }
};

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("ui-corvi-page");
  const bundle = join(tmp, "page");
  await buildPage(bundle);
  fake = startFakeCorvi(bundle);
  browser = await launchBrowser();
}, budget(120_000));

afterEach(async () => {
  await closePages(browser, "ui-corvi");
});

afterAll(async () => {
  if (!usable) return;
  await browser?.close();
  await fake?.stop();
  if (tmp !== undefined) await rm(tmp, { recursive: true, force: true });
}, budget(60_000));

const open = async (path: string): Promise<Page> => {
  const page = watchPage(await browser!.newPage({ viewport: { width: 1280, height: 900 } }));
  await page.goto(`${fake.url}${path}`, { waitUntil: "domcontentloaded" });
  return page;
};

test.skipIf(!usable)(
  "the home page lists the change the server has",
  async () => {
    const page = await open("/");
    await page
      .getByText(CHANGE.title)
      .first()
      .waitFor({ timeout: budget(15_000) });
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "the change's terminal view mounts the slot's pane on the active window's session",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/terminals`);
    const pane = page.locator(".stub-terminal");
    await pane.waitFor({ timeout: budget(15_000) });
    expect(await pane.getAttribute("data-change")).toBe(CHANGE.id);
    expect(await pane.getAttribute("data-url")).toBe(TERMINAL_URL);
    expect(await pane.getAttribute("data-session")).toBe(WINDOW.pane);
    expect(await pane.getAttribute("data-visible")).toBe("true");
    expect(await pane.getAttribute("data-platform")).toBe("linux");
    // The pane reads the UI's monospace stack: the slot carries the page's fonts, not the pane's own.
    expect(await pane.getAttribute("data-font")).not.toBe("");
    // The window the pane shows is the tab the UI draws for it.
    await page.locator(".window-tab", { hasText: WINDOW.label }).waitFor({ timeout: budget(5_000) });
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "the pane stays mounted but hidden on the change's other pages",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/terminals`);
    const pane = page.locator(".stub-terminal");
    await pane.waitFor({ timeout: budget(15_000) });
    await page.locator(".change-tabs .tab", { hasText: "Plan" }).click();
    // The shells live on while another page shows: hidden, not unmounted, and told so.
    await page
      .locator('.stub-terminal[data-visible="false"]')
      .waitFor({ state: "attached", timeout: budget(5_000) });
    expect(await page.locator(".terminal-host").getAttribute("hidden")).not.toBeNull();
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "the change's menu opens the slot's cheat sheet, and closing it hands the focus back to the pane",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/terminals`);
    const pane = page.locator(".stub-terminal");
    await pane.waitFor({ timeout: budget(15_000) });
    const before = Number(await pane.getAttribute("data-focus-request"));
    await page.locator(".change-bar button", { hasText: "Actions" }).click();
    await page.getByRole("button", { name: "terminal cheat sheet" }).click();
    const sheet = page.locator(".stub-cheat-sheet");
    await sheet.waitFor({ timeout: budget(5_000) });
    await sheet.getByRole("button", { name: "close" }).click();
    await sheet.waitFor({ state: "detached", timeout: budget(5_000) });
    // The sheet is modal, so the browser moved the focus into it: closing asks the pane to take it back.
    await page
      .locator(`.stub-terminal[data-focus-request="${before + 1}"]`)
      .waitFor({ timeout: budget(5_000) });
  },
  budget(60_000),
);
