import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { DirectoryListingDto } from "@corvi/contracts/api";
import type { Settings, SettingsView } from "@corvi/contracts/settings-view";
import { budget } from "@corvi/test-support/wait";
import { settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The settings picker that drives the directory browser: what the page decides — whether a
 * request carries the hidden flag, which directory it opens on, and which path a choice writes —
 * through the dialog, by mouse and by keyboard. Which directory the route itself opens on and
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

test.skipIf(!usable)(
  "the settings picker walks, reveals hidden directories and writes the choice",
  async () => {
    const page = await openSettings(START);
    // By its aria-label rather than `field.locator("input")`: the picker's dialog lives inside the
    // same field, and its filter box and checkbox are inputs too once it is open.
    const input = page.getByLabel("Repositories directory");
    // The file's value: the picker has a place of its own to open on.
    expect(await input.inputValue()).toBe(START);

    await browse(page);
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    expect((await dialog.locator("h3").innerText()).trim()).toBe("Choose a directory");
    // Opened on the field's own value — the subdirectory, not the global start. Wait for the first
    // response before counting: the dialog says "loading…" until the listing lands.
    await dialog.locator(".entries button.dir").first().waitFor();
    expect(await dialog.locator(".entries button.dir", { hasText: "inner" }).count()).toBe(1);
    // And no dot-directories: the request did not ask for them.
    expect(await dialog.locator(".entries button.dir", { hasText: ".git" }).count()).toBe(0);

    // The filter narrows what arrived, and a miss says so rather than looking empty.
    await dialog.locator("input.filter").fill("nothing");
    await dialog.locator(".entries .hint", { hasText: "nothing matches" }).waitFor();
    await dialog.locator("input.filter").fill("");

    await dialog.locator('input[type="checkbox"]').check();
    await dialog.locator(".entries button.dir", { hasText: ".git" }).first().waitFor();

    // Up to the global directory, hidden still shown: the flag travels with the listing.
    await dialog.getByRole("button", { name: "Up" }).click();
    await dialog.locator(".entries button.dir", { hasText: ".secret" }).first().waitFor();
    await dialog.locator(".entries button.dir", { hasText: "alpha" }).first().waitFor();

    await dialog.getByRole("button", { name: "Use this directory" }).click();
    expect(await input.inputValue()).toBe(GLOBAL);

    // Save writes it, and a reload reads it back from the file.
    await page.getByRole("button", { name: "Save" }).click();
    await page.waitForSelector(".hint.saved", { timeout: budget(10_000) });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".settings-tree");
    expect(await page.getByLabel("Repositories directory").inputValue()).toBe(GLOBAL);
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "the picker is driven from the keyboard too",
  async () => {
    // The field on the global directory: two rows once the dot-directories are in.
    const page = await openSettings(GLOBAL);
    await browse(page);
    const dialog = page.locator("dialog[open]");
    await dialog.locator(".entries button.dir").first().waitFor();

    // The same pane as the repository browser, and the same start: the filter has the keyboard and
    // the first row is the selection, so a keypress has somewhere to land.
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
      "Filter directories",
    );
    const chosen = async (): Promise<string> =>
      (await dialog.locator(".entries button.dir.selected").innerText()).trim();
    expect(await chosen()).toBe("alpha/");

    // One row only, so both arrows land back on it; the dot-directories add the second, and the
    // selection starts over at the top of the list the toggle asked for.
    await page.keyboard.press("ArrowDown");
    expect(await chosen()).toBe("alpha/");
    await dialog.locator('input[type="checkbox"]').check();
    await dialog.locator(".entries button.dir", { hasText: ".secret" }).first().waitFor();
    expect(await chosen()).toBe(".secret/");
    await page.keyboard.press("ArrowUp");
    expect(await chosen()).toBe("alpha/");
    await page.keyboard.press("ArrowDown");
    expect(await chosen()).toBe(".secret/");
    await page.keyboard.press("ArrowDown");
    expect(await chosen()).toBe("alpha/");

    // Enter walks in and Alt+↑ comes back out; the filter keeps the keyboard throughout.
    await page.keyboard.press("Enter");
    await dialog.locator(".entries button.dir", { hasText: "inner" }).first().waitFor();
    expect(await dialog.locator(".breadcrumb").innerText()).toContain("alpha");
    // Hidden directories are still shown, so `.git` is the first row of the new listing.
    expect(await chosen()).toBe(".git/");
    await page.keyboard.press("Alt+ArrowUp");
    await dialog.locator(".entries button.dir", { hasText: ".secret" }).first().waitFor();
    expect(await chosen()).toBe(".secret/");

    // The picker has no row action, so its keymap lists three chords and not a fourth. The
    // mouseover says the same thing without the click.
    await dialog.locator("button.keys").click();
    const keymap = dialog.locator(".keymap");
    await keymap.waitFor();
    expect(await keymap.locator("li").count()).toBe(3);
    expect(await keymap.innerText()).not.toContain("Shift+Enter");
    const title = await dialog.locator("button.keys").getAttribute("title");
    expect(title).toContain("Alt+↑ up");
    expect(title).not.toContain("Shift+Enter");

    // Leaving the map open is remembered, so it is still open the next time the picker opens.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".settings-tree");
    await browse(page);
    await page.locator("dialog[open] .keymap").waitFor();
    await page.locator("dialog[open]").getByRole("button", { name: "Cancel" }).click();
    await page.waitForSelector("dialog[open]", { state: "hidden" });
  },
  budget(60_000),
);
