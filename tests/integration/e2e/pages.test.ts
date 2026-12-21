import { test, expect, beforeAll, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { type Browser, type Locator, type Page } from "playwright";
import {
  budget,
  checkoutsOf,
  closePages,
  openBrowser,
  stopRunHost,
  testTempDir,
  startTestServer,
  VIEWPORT,
  withPage,
  gitRepo,
} from "../helpers.ts";

/**
 * The pages against the real server, in the engine the app renders in.
 *
 * The app's window is Electron, and Electron is Chromium, so Chromium is what these tests drive —
 * the engine `bun run shot` captures too, and the one every browser check in this repository
 * agrees on. A missing Chromium is skipped rather than failed: a red suite for an absent browser
 * says nothing about Corvi.
 *
 * Only what needs the server is here: every route read with its real answers, failing on anything
 * the engine complains about; a settings save through the real file; a checkout read from a real
 * worktree; and a feedback entry that becomes a real change. What the pages do with the answers they
 * get is tested against a fake, in `packages/ui-corvi/test/`:
 * - `dashboard.page.test.ts`: the cards' editors, the notes, a long ticket title;
 * - `pageChrome.page.test.ts`: the title row, the tab row and the window's edges;
 * - `changeNavigation.page.test.ts`: the views, the state and Actions menus, the drawer;
 * - `wizard.page.test.ts`, `plan.page.test.ts`, `repoBrowser.page.test.ts`: an idea, its plan, and
 *   picking its repositories;
 * - `settingsGuard.page.test.ts`: leaving settings unsaved, and the right-click menu's setting;
 * - `azureDevops.page.test.ts`: the Azure DevOps page and its deploy dialog.
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
const id = "PROJ-PAGES";

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("pages");
  const repo = await gitRepo(tmp, "example-api");

  // serverEnv gives the file its own changes, config, page build and cache, and
  // port 0: the OS picks a free one, so parallel workers never collide. Readiness is the
  // server's own `corvi on <url>` line.
  ({ server, url } = await startTestServer(tmp, { env: { CORVI_REPOSITORIES_DIRECTORY: tmp } }));
  const first = await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id, branch: `${id}-x`, checkouts: checkoutsOf([repo]) }),
  });
  expect(first.ok).toBe(true);
});

afterAll(async () => {
  if (!usable) return;
  // Whatever pages a failed test left open are screenshotted for CI's failure artifacts first.
  await closePages(browser, "pages");
  await browser?.close();
  server?.kill();
  await server?.exited;
  // The terminal host outlives its server by design, so it is ended here should one have started.
  await stopRunHost(tmp);
  await rm(tmp, { recursive: true, force: true });
});

/** Open a page and hand back whatever the engine objected to. */
async function open(path: string, ready: string): Promise<string[]> {
  return withPage(
    browser,
    async (page) => {
      const complaints: string[] = [];
      page.on("pageerror", (e) => complaints.push(`${path}: ${e.message}`));
      page.on("console", (m) => m.type() === "error" && complaints.push(`${path}: ${m.text()}`));
      // Not networkidle: the pages poll, so there is no idle moment to wait for.
      await page.goto(`${url}${path}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(ready, { timeout: 15_000 });
      await page.waitForTimeout(500); // long enough for the first round of requests to come back
      return complaints;
    },
    VIEWPORT,
  );
}

/** The settings tree's row for one section, by its label. */
const settingsNode = (page: Page, label: string): Locator =>
  page.locator(".settings-tree").getByRole("button", { name: label, exact: true });

test.skipIf(!usable)(
  "every page renders without the engine complaining",
  async () => {
    const pages: [string, string][] = [
      ["/", ".change-card"],
      ["/new", ".wizard"],
      ["/azure-devops", ".page"],
      ["/settings", ".settings-tree"],
      ["/configuration", ".configuration-page"],
      [`/changes/${id}`, ".plan-page"],
      [`/changes/${id}/dashboard`, ".widget"],
      [`/changes/${id}/plan`, ".plan-page"],
      [`/changes/${id}/review`, ".local"],
    ];

    const complaints: string[] = [];
    for (const [path, ready] of pages) complaints.push(...(await open(path, ready)));
    expect(complaints).toEqual([]);
  },
  120_000,
);

test.skipIf(!usable)(
  "the settings page reads and writes",
  async () => {
    // The page whose failure mode is a sentence about nothing: /api/settings answering with the
    // app's own HTML, parsed as JSON.
    const page = await browser.newPage({ viewport: VIEWPORT });
    try {
      await page.goto(`${url}/settings`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".settings-tree");
      expect(await page.locator(".error-banner").count()).toBe(0);

      // One section at a time: the page opens on Locations, and the Jira field is not there
      // until its row in the tree is chosen. The scope bar (Global and the workspaces) sits
      // inside the detail view, above the fields.
      expect((await page.locator(".settings-detail .breadcrumb").innerText()).trim()).toBe(
        "Workspace \u203a Locations",
      );
      expect(await page.getByLabel("Transition on completing one").count()).toBe(0);

      // The extension's settings are on its own tree row now, so the page has to be asked for it.
      await settingsNode(page, "Jira").click();
      await page.getByLabel("Transition on completing one").fill("Ready for release");
      await page.getByRole("button", { name: "Save" }).click();
      await page.waitForSelector(".hint.saved", { timeout: 10_000 });

      // The window's own section, whose one setting so far is the right-click menu: taking it away is
      // the decision that gets written down, since a menu is the default.
      const box = page.getByLabel("Right-click menu");
      await settingsNode(page, "Window").click();
      await box.uncheck();
      await page.getByRole("button", { name: "Save" }).click();
      await page.waitForSelector(".hint.saved", { timeout: 10_000 });
      expect(await box.isChecked()).toBe(false);

      // And putting it back clears the decision, so the default applies again. The box reads the
      // decision or the default — never the effective value, which *is* the file's value, and which
      // made "off" the only state you could reach.
      await box.check();
      expect(await box.isChecked()).toBe(true);
      await page.getByRole("button", { name: "Save" }).click();
      await page.waitForSelector(".hint.saved", { timeout: 10_000 });
      expect(await box.isChecked()).toBe(true);
    } finally {
      await page.close();
    }

    const written = (await fetch(`${url}/api/settings`).then((r) => r.json())) as {
      file: { extensionSettings?: { jira?: { doneTransition?: string } }; contextMenu?: boolean };
      effective: { contextMenu: boolean };
    };
    // The Jira fields are the extension's own now, stored under its name rather than as
    // top-level config keys.
    expect(written.file.extensionSettings?.jira?.doneTransition).toBe("Ready for release");
    expect(written.file.contextMenu).toBe(true);
    expect(written.effective.contextMenu).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "the checkouts card reads the change's repositories through the typed client",
  async () => {
    // The first browser consumer of the new slice: the card fetches the typed operation, decodes
    // the DTO, and shows the projected state and the branch the worktree actually holds.
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        const card = page.locator('[data-testid="checkouts"]');
        await card.locator(".checkout-row").first().waitFor();
        expect(await card.locator(".checkout-name").first().innerText()).toBe("example-api");
        expect(await card.locator(".checkout-state").first().innerText()).toBe("Active");
        expect(await card.locator(".checkout-detail").first().innerText()).toContain(`${id}-x`);
      },
      { width: 1440, height: 900 },
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the feedback page creates, edits, converts and deletes entries",
  async () =>
    withPage(
      browser,
      async (page) => {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".sidebar");
        await page.locator(".sidebar button.entry", { hasText: "Feedback" }).click();
        await page.waitForURL("**/feedback");
        await page.waitForSelector(".feedback-page");

        // "New" opens the dialog; Cancel closes it without writing anything.
        await page.getByRole("button", { name: "New", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "New feedback" });
        await dialog.waitFor({ state: "visible" });
        await dialog.getByLabel("Description", { exact: true }).fill("Discarded thought");
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await dialog.waitFor({ state: "detached" });

        // Create a new entry with only description, kind and tag. The repository editor opens
        // over the dialog behind "Edit…": Escape and Ctrl+Enter there close the editor only.
        await page.getByRole("button", { name: "New", exact: true }).click();
        await dialog.getByLabel("Description", { exact: true }).fill("Improve test runner speed");
        const editor = page.locator("dialog.wide", { hasText: "Select the repositories" });
        await dialog.locator(".repos-field").getByRole("button", { name: "Edit…" }).click();
        await editor.waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await editor.waitFor({ state: "hidden" });
        await dialog.locator(".repos-field").getByRole("button", { name: "Edit…" }).click();
        await editor.waitFor({ state: "visible" });
        await page.keyboard.press("Control+Enter");
        await editor.waitFor({ state: "hidden" });
        expect(await dialog.isVisible()).toBe(true);
        expect(await dialog.getByLabel("Description", { exact: true }).inputValue()).toBe(
          "Improve test runner speed",
        );
        await dialog.getByLabel("Kind", { exact: true }).selectOption("improvement");
        await dialog.getByLabel("Tags", { exact: true }).fill("testing, perf");
        await dialog.getByRole("button", { name: "Add", exact: true }).click();
        await dialog.waitFor({ state: "detached", timeout: budget(5000) });

        const row = page.locator(".feedback-row", { hasText: "Improve test runner speed" });
        await row.waitFor({ state: "visible", timeout: budget(5000) });
        expect(await page.locator(".feedback-row", { hasText: "Discarded thought" }).count()).toBe(0);

        // The sidebar's bottom row writes an entry without leaving the page that is open.
        await page.getByRole("button", { name: "New feedback", exact: true }).click();
        await dialog.getByLabel("Description", { exact: true }).fill("Written from the sidebar");
        await dialog.getByLabel("Description", { exact: true }).press("Control+Enter");
        await dialog.waitFor({ state: "detached", timeout: budget(5000) });
        await page
          .locator(".feedback-row", { hasText: "Written from the sidebar" })
          .waitFor({ state: "visible", timeout: budget(5000) });
        expect(new URL(page.url()).pathname).toBe("/feedback");

        // The detail panel shows the repositories behind "Edit…", like the wizard.
        await row.click();
        await page.waitForSelector(".feedback-detail");
        await page.locator(".feedback-detail .repos-field").getByRole("button", { name: "Edit…" }).waitFor();

        // Converting opens the new change.
        await page.getByRole("button", { name: "Convert to change" }).click();
        await page.waitForURL("**/changes/**", { timeout: budget(5000) });

        // On a change's page, the sidebar's dialog starts with that change picked, and closing it
        // leaves the page where it was.
        const changeUrl = page.url();
        await page.getByRole("button", { name: "New feedback", exact: true }).click();
        await dialog.waitFor({ state: "visible" });
        // The id the URL names; the picker settles on it once the changes list has the new change.
        const onScreen = decodeURIComponent(new URL(changeUrl).pathname.split("/")[2] ?? "");
        expect(onScreen).not.toBe("");
        const changePicker = dialog.getByLabel("Change", { exact: true });
        const until = Date.now() + budget(5000);
        while ((await changePicker.inputValue()) !== onScreen && Date.now() < until) {
          await page.waitForTimeout(100);
        }
        expect(await changePicker.inputValue()).toBe(onScreen);
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await dialog.waitFor({ state: "detached" });
        expect(page.url()).toBe(changeUrl);

        // Back on the page, the entry is done and links to its change.
        await page.locator(".sidebar button.entry", { hasText: "Feedback" }).click();
        await page.waitForURL("**/feedback");
        await page
          .getByRole("group", { name: "Status filter" })
          .getByRole("button", { name: "done" })
          .click();
        await row.waitFor({ state: "visible", timeout: budget(5000) });
        await row.click();
        const openBtn = page.getByRole("button", { name: /Open change / });
        await openBtn.waitFor({ state: "visible", timeout: budget(5000) });

        // Delete with confirm dialog accepted.
        page.once("dialog", (dialog) => void dialog.accept());
        await page.getByRole("button", { name: "Delete", exact: true }).click();
        await row.waitFor({ state: "detached", timeout: budget(5000) });
      },
      VIEWPORT,
    ),
  45_000,
);
