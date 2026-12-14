import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { usePageHarness } from "./page/harness.ts";

/**
 * The file browser in Corvi (`FileBrowserPane`, on the sandbox page): its controls in leader mode.
 * `Ctrl+Space` lays the page row's keys on them in the order they are laid out — the root, the
 * address, the toolbar, the filter — a key presses its control, and a menu the browser opens is
 * numbered like any other. The browser's own keys and operations are its package's page tests
 * (`packages/ui-file-browser/test/`).
 */
const { usable, open } = await usePageHarness("file-browser-sandbox");

const openSandbox = async (): Promise<Page> => {
  const page = await open("/sandbox/file-browser");
  await page.waitForSelector(".sandbox-page .fb-tree [role='treeitem']");
  return page;
};

const keys = (page: Page): Promise<readonly string[]> =>
  page.$$eval(".leader-key", (badges) => badges.map((badge) => badge.textContent ?? ""));

test.skipIf(!usable)(
  "the browser's controls take the page row's keys, in order",
  async () => {
    const page = await openSandbox();
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".leader-key")].some((b) => b.textContent === "K"),
    );
    // Root, address, new file, new folder, from a template, actions, collapse (disabled: nothing is
    // open, so it wears no key), filter.
    expect(await keys(page)).toEqual(expect.arrayContaining(["A", "S", "D", "F", "G", "H", "K"]));
    expect(await keys(page)).not.toContain("J");

    // D is New file: the name field opens with the focus in it.
    await page.keyboard.press("d");
    await page.waitForSelector(".fb-name-field input:focus");
    await page.keyboard.type("from-the-leader.md");
    await page.keyboard.press("Enter");
    await page.waitForSelector('.fb-tree [data-path="from-the-leader.md"]');
    await page.waitForSelector('.sandbox-log li:has-text("made from-the-leader.md")');
  },
  45_000,
);

test.skipIf(!usable)(
  "a menu the browser opens is numbered, and a number runs its item",
  async () => {
    const page = await openSandbox();
    await page.locator('.fb-tree [data-path="notes.txt"]').click();
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // H is the cursor row's actions: the menu opens and the mode numbers it.
    await page.keyboard.press("h");
    await page.waitForSelector(".fb-menu");
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".leader-key")].some((b) => b.textContent === "1"),
    );
    const labels = await page.$$eval(".fb-menu [role='menuitem']:not(:disabled) .fb-menu-label", (items) =>
      items.map((item) => item.textContent),
    );
    const rename = labels.indexOf("Rename");
    expect(rename).toBeGreaterThanOrEqual(0);
    await page.keyboard.press(String(rename + 1));
    await page.waitForSelector(".fb-name-field input:focus");
    expect(await page.inputValue(".fb-name-field input")).toBe("notes.txt");
  },
  45_000,
);

test.skipIf(!usable)(
  "Escape on the browser's menu closes the menu and keeps the keycaps",
  async () => {
    const page = await openSandbox();
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("h");
    await page.waitForSelector(".fb-menu[data-leader-menu]");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".fb-menu", { state: "detached" });
    // The mode is still on, with its letters back.
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".leader-key")].some((b) => b.textContent === "D"),
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the tree's plain keys stay the tree's, and the leader chord still works from inside it",
  async () => {
    const page = await openSandbox();
    await page.focus(".fb-tree");
    const path = new URL(page.url()).pathname;
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    expect(
      await page.$eval(
        ".fb-tree",
        (tree) => tree.querySelector<HTMLElement>('[aria-selected="true"]')?.dataset.path,
      ),
    ).toBe("empty");
    // No key of the tree's moved the app anywhere.
    expect(new URL(page.url()).pathname).toBe(path);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });
    // Back in the tree, which still answers its keys.
    await page.keyboard.press("ArrowDown");
    expect(
      await page.$eval(
        ".fb-tree",
        (tree) => tree.querySelector<HTMLElement>('[aria-selected="true"]')?.dataset.path,
      ),
    ).toBe("prompts");
  },
  45_000,
);

test.skipIf(!usable)(
  "the toolbar and the tree read in the app's theme",
  async () => {
    const page = await openSandbox();
    // The package's sheet is in the app's: its rows are laid out, not unstyled blocks.
    const row = await page.locator('.fb-tree [data-path="README.md"]').boundingBox();
    expect(row?.height).toBeGreaterThanOrEqual(22);
    expect(row?.height).toBeLessThanOrEqual(32);
    expect(await page.locator(".fb-toolbar .fb-tool").count()).toBeGreaterThanOrEqual(5);
  },
  45_000,
);

test.skipIf(!usable)(
  "after a root switch the keys press the new root's controls",
  async () => {
    const page = await openSandbox();
    await page.click(".sandbox-page button.fb-root");
    await page.click('[role="menuitem"]:has-text("Built-in")');
    await page.waitForSelector('.sandbox-page .fb-tree[aria-label="Files in Built-in"] [role="treeitem"]');
    await page.locator(".sandbox-page .fb-tree [role='treeitem']:not([aria-expanded])").first().click();
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".leader-key")].some((b) => b.textContent === "G"),
    );
    // A read-only root makes nothing: root, address, the row's actions, collapse (disabled, so no
    // key) and the filter. In the workspace D was New file.
    expect(await keys(page)).toEqual(expect.arrayContaining(["A", "S", "D", "G"]));
    expect(await keys(page)).not.toContain("F");
    expect(await keys(page)).not.toContain("H");
    // D is the row's actions in the new root: the menu opens as a leader layer.
    await page.keyboard.press("d");
    await page.waitForSelector(".fb-menu[data-leader-menu]");
    expect(
      await page.$$eval(".fb-menu [role='menuitem'] .fb-menu-label", (items) =>
        items.map((i) => i.textContent),
      ),
    ).not.toContain("New file");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".fb-menu", { state: "detached" });
  },
  45_000,
);
