import { test, expect, beforeAll, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, type Page } from "playwright";

import type { ProjectDetailDto } from "@corvi/contracts/projects";

import {
  budget,
  closePages,
  openBrowser,
  startTestServer,
  stopTestServer,
  testTempDir,
  until,
  withPage,
} from "../../helpers.ts";

/**
 * A project's terminals through a real browser, server and terminal host: two tabs, each its own shell
 * in the project's folder, still there after a reload, and one closed from its menu. The tab row and
 * the pane are a change's own (`terminal.test.ts`); this is that they serve a project too.
 *
 * As there, a command is checked by the file it writes, not by the drawn text.
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("project-terminal");
  ({ server, url } = await startTestServer(tmp));
});

afterAll(async () => {
  if (!usable) return;
  await closePages(browser, "project-terminal");
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

const fileText = (path: string): Promise<string> =>
  Bun.file(path)
    .text()
    .catch(() => "");

/** Open a shell with the tab row's +. */
const openShell = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "new terminal" }).click();
  const dialog = page.getByRole("dialog", { name: "new terminal" });
  await dialog.getByRole("button", { name: "Open shell" }).click();
  await dialog.waitFor({ state: "hidden" });
};

/** Type one command into the terminal on screen, once it is attached and has the keyboard. */
const type = async (page: Page, command: string): Promise<void> => {
  await page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(60_000) });
  await until(
    async () => {
      await page.locator(".terminal-screen:not([hidden])").click();
      return page.evaluate(
        () =>
          document.querySelector(".terminal-screen:not([hidden])")?.contains(document.activeElement) === true,
      );
    },
    true,
    budget(20_000),
  );
  await page.keyboard.type(`${command}\n`);
};

test.skipIf(!usable)(
  "a project's two terminals run in its folder, survive a reload, and close",
  async () => {
    const made = await fetch(`${url}/api/projects`, {
      method: "POST",
      body: JSON.stringify({ title: "Field notes" }),
    });
    expect(made.status).toBe(201);
    const project = (await made.json()) as ProjectDetailDto;
    const at = (file: string): string => join(project.path, file);

    await withPage(browser, async (page) => {
      await page.goto(`${url}/projects/${project.workspace}/${project.id}`, {
        waitUntil: "domcontentloaded",
      });
      const tabs = page.locator(".change-tabs .window-tab:not(.new)");
      const current = page.locator(".change-tabs .window-tab.current");
      const currentId = (): Promise<string | null> => current.getAttribute("data-window-id");
      await openShell(page);
      await until(() => tabs.count(), 1, budget(20_000));
      const first = await currentId();
      await type(page, 'shell=first; printf "%s" "$shell $CORVI_PROJECT_ID" > first.txt');
      await until(() => fileText(at("first.txt")), `first ${project.id}`, budget(60_000));

      await openShell(page);
      await until(() => tabs.count(), 2, budget(20_000));
      await until(async () => (await currentId()) !== first, true, budget(10_000));
      await type(page, 'printf "%s" "${shell:-second}" > second.txt');
      await until(() => fileText(at("second.txt")), "second", budget(60_000));

      // Back on the first tab, after a reload: the same shell, with what was set in it.
      await page.reload({ waitUntil: "domcontentloaded" });
      await until(() => tabs.count(), 2, budget(20_000));
      await page.locator(`.window-tab[data-window-id="${first}"]`).click();
      await until(currentId, first, budget(10_000));
      await type(page, 'printf "%s" "${shell:-lost}" > again.txt');
      await until(() => fileText(at("again.txt")), "first", budget(60_000));

      await current.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Close" }).click();
      // It asks when something still runs in it; a shell at its prompt goes at once.
      await until(() => tabs.count(), 1, budget(20_000));
      expect(await currentId()).not.toBe(first);
    });
  },
  240_000,
);
