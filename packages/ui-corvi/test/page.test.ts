import { expect, test } from "bun:test";
import { budget } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, TERMINAL_URL, WINDOW } from "./page/server.ts";

/**
 * The Corvi UI through a real browser, on its own test page: the whole UI with a stub in its
 * terminal slot (`test/page/main.tsx`), against a small fake of the API (`test/page/server.ts`), and
 * no Corvi server. What the UI hands the terminal it composes, and that the change page reaches
 * it. The app's own page tests, against the real server and with the real terminal, are
 * `tests/integration/e2e/`.
 *
 * Skipped where the browser is missing.
 */

const { usable, open } = await usePageHarness("ui-corvi-page");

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
    expect(await pane.getAttribute("data-role")).toBe("change");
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
