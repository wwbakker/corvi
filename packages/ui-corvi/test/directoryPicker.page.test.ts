import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { DirectoryListingDto } from "@corvi/contracts/api";
import type { Settings, SettingsView } from "@corvi/contracts/settings-view";
import { budget } from "@corvi/test-support/wait";
import { settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The settings picker that drives the directory browser: what the page decides — whether a
 * request carries the hidden flag, which directory it opens on, and which path a choice writes —
 * through the dialog's file browser, by mouse and by keyboard. The browser's own keys are its
 * package's (`packages/ui-file-browser/test/browser.page.test.ts`). Which directory the route itself opens on and
 * what `hidden=1` adds are the server's (`apps/server/test/repos.route.test.ts`); the fake lists a small
 * tree the way the route does.
 */
const { usable, open } = await usePageHarness("directory-picker");

const GLOBAL = "/home/me/repos";
/** The configured start directory: a subdirectory of the global one, so the two differ. */
const START = `${GLOBAL}/alpha`;

/** Each directory's subdirectories, dot-directories included. */
const tree: Record<string, readonly string[]> = {
  [GLOBAL]: [".secret", "alpha"],
  [START]: [".git", "inner"],
  [`${START}/inner`]: [],
  [`${GLOBAL}/.secret`]: [],
  [`${START}/.git`]: [],
};

/** The route as the page sees it: the asked path (else the start), dot-directories only when asked. */
const listing = (path: string, hidden: boolean): DirectoryListingDto => ({
  path,
  entries: (tree[path] ?? [])
    .filter((name) => hidden || !name.startsWith("."))
    .map((name) => ({
      path: `${path}/${name}`,
      name,
      isRepo: (tree[`${path}/${name}`] ?? []).includes(".git"),
    })),
});

/** The settings page over the tree, with the field set to `directory`, keeping what Save writes so
 * a reload reads it back. */
const openSettings = async (directory: string): Promise<Page> => {
  let file: Settings = { ...settings.file, repositoriesDirectory: directory };
  const view = (): SettingsView => ({
    ...settings,
    file,
    effective: { ...settings.effective, repositoriesDirectory: file.repositoriesDirectory ?? START },
  });
  const handle: FakeHandler = (request) => {
    if (request.path === "/api/repos")
      return listing(request.search.get("path") ?? START, request.search.get("hidden") === "1");
    if (request.path !== "/api/settings") return undefined;
    if (request.method === "PUT") file = request.body as Settings;
    return view();
  };
  const page = await open("/settings", { handle });
  await page.waitForSelector(".settings-tree");
  return page;
};

const browse = async (page: Page): Promise<void> => {
  const field = page.locator(".settings .field").filter({ has: page.getByLabel("Repositories directory") });
  await field.getByRole("button", { name: "Browse" }).click();
};

/** The picker's row for an absolute directory: the browser names it by its path below `/`. */
const rowOf = (page: Page, absolute: string): Locator =>
  page.locator(`dialog[open] .fb-tree [data-path="${absolute.slice(1)}"]`);

test.skipIf(!usable)(
  "the settings picker walks, reveals hidden directories and writes the choice",
  async () => {
    const page = await openSettings(START);
    const input = page.getByLabel("Repositories directory");
    // The file's value: the picker has a place of its own to open on.
    expect(await input.inputValue()).toBe(START);

    await browse(page);
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    expect((await dialog.locator("h3").innerText()).trim()).toBe("Choose a directory");
    // Opened on the field's own value — the subdirectory, not the global start.
    await rowOf(page, `${START}/inner`).waitFor();
    // And no dot-directories: the request did not ask for them.
    expect(await rowOf(page, `${START}/.git`).count()).toBe(0);
    // With nothing under the cursor, the choice is the folder on screen.
    await dialog.locator(".hint code", { hasText: START }).waitFor();

    // Hidden directories come in, from the same folder.
    await dialog.getByLabel("Show hidden directories").check();
    await rowOf(page, `${START}/.git`).waitFor();

    // Up to the global directory, hidden still shown: the flag travels with the listing.
    await dialog.locator(".fb-crumb", { hasText: "repos" }).click();
    await rowOf(page, `${GLOBAL}/.secret`).waitFor();
    await rowOf(page, START).waitFor();

    await dialog.getByRole("button", { name: "Use this directory" }).click();
    expect(await input.inputValue()).toBe(GLOBAL);

    // Save writes it, and a reload reads it back from the file.
    await page.getByRole("button", { name: "Save" }).click();
    await page.waitForSelector(".hint.saved", { timeout: budget(10_000) });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".settings-tree");
    expect(await page.getByLabel("Repositories directory").inputValue()).toBe(GLOBAL);
  },
  60_000,
);

test.skipIf(!usable)(
  "the picker is driven from the keyboard: the cursor's folder is the choice, and Enter takes it",
  async () => {
    const page = await openSettings(GLOBAL);
    await browse(page);
    const dialog = page.locator("dialog[open]");
    await rowOf(page, START).waitFor();
    // The tree has the keyboard as the dialog opens.
    expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("tree");

    // The cursor's folder is what the dialog would choose.
    await page.keyboard.press("ArrowDown");
    await dialog.locator(".hint code", { hasText: START }).waitFor();
    // → unfolds it, and the cursor moves into it.
    await page.keyboard.press("ArrowRight");
    await rowOf(page, `${START}/inner`).waitFor();
    await page.keyboard.press("ArrowDown");
    await dialog.locator(".hint code", { hasText: `${START}/inner` }).waitFor();

    // Enter chooses it and closes the dialog.
    await page.keyboard.press("Enter");
    await page.waitForSelector("dialog[open]", { state: "hidden" });
    expect(await page.getByLabel("Repositories directory").inputValue()).toBe(`${START}/inner`);
  },
  60_000,
);

test.skipIf(!usable)(
  "Ctrl+Enter uses the directory, and Cancel leaves the field alone",
  async () => {
    const page = await openSettings(START);
    await browse(page);
    await rowOf(page, `${START}/inner`).waitFor();
    await page.locator("dialog[open]").getByRole("button", { name: "Cancel" }).click();
    await page.waitForSelector("dialog[open]", { state: "hidden" });
    expect(await page.getByLabel("Repositories directory").inputValue()).toBe(START);

    await browse(page);
    await rowOf(page, `${START}/inner`).waitFor();
    await page.keyboard.press("ArrowDown");
    await page.locator("dialog[open] .hint code", { hasText: `${START}/inner` }).waitFor();
    await page.keyboard.press("Control+Enter");
    await page.waitForSelector("dialog[open]", { state: "hidden" });
    expect(await page.getByLabel("Repositories directory").inputValue()).toBe(`${START}/inner`);
  },
  60_000,
);
