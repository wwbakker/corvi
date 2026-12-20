import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { budget, poll } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";

/**
 * The browser through a real page (`test/page/`): keyboard navigation, the context menu, each file
 * operation, the address bar, the root switcher, the filter, the pickers' mode and the host's
 * decorations, against the page's memory providers. What an operation did is read back from the
 * provider (`window.fileBrowserTest`), not only from the rows.
 *
 * Skipped where the browser is missing.
 */
const harness = await usePageHarness("file-browser");

type Seam = {
  addFile: (path: string) => Promise<void>;
  failList: (dir: string) => void;
  touch: () => void;
  changes: unknown[];
  opened: string[];
  picked: string[];
  expanded: string[][];
  hostMenu: string[];
  copied: string[];
  asked: string[];
  files: () => Promise<readonly string[]>;
  read: (path: string) => Promise<string>;
  hold: (operation: string, path: string, root?: string) => void;
  release: (operation: string, path: string, root?: string) => void;
  dieOnDelete: (path: string) => void;
  refuse: (path: string) => void;
  refCalls: readonly string[];
  handle: { controls: () => readonly { label: string }[] } | null;
  pending: (root?: string) => readonly string[];
};
const seam = <T>(page: Page, read: (seam: Seam) => T | Promise<T>): Promise<T> =>
  page.evaluate(
    // The function crosses into the page as source text, so it is rebuilt there.
    (source) =>
      (new Function("seam", `return (${source})(seam)`) as (s: Seam) => T)(
        (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest,
      ),
    read.toString(),
  );
const files = (page: Page): Promise<readonly string[]> => seam(page, (s) => s.files());

/** The rows on screen, indented by level. */
const rows = (page: Page): Promise<readonly string[]> =>
  page.$$eval('[role="tree"] [role="treeitem"]', (items) =>
    items.map(
      (item) =>
        `${"  ".repeat(Number(item.getAttribute("aria-level")) - 1)}${(item as HTMLElement).dataset.path}`,
    ),
  );
/** The rows once they are `want`: the tree renders an operation's result a frame after the
 * provider has it, and a folder's rows after its listing arrives. */
const rowsSettle = (page: Page, want: readonly string[]): Promise<readonly string[]> =>
  poll(
    () => rows(page),
    (got) => JSON.stringify(got) === JSON.stringify(want),
    budget(5_000),
    50,
  );
const cursorSettles = (page: Page, want: string | null): Promise<string | null> =>
  poll(
    () => cursor(page),
    (got) => got === want,
    budget(5_000),
    50,
  );
const cursor = (page: Page): Promise<string | null> =>
  page.$eval(
    '[role="tree"]',
    (tree) => tree.querySelector<HTMLElement>("[data-cursor]")?.dataset.path ?? null,
  );
const focusTree = (page: Page): Promise<void> => page.focus('[role="tree"]');
/** The selected rows' paths, in row order. */
const selected = (page: Page): Promise<readonly string[]> =>
  page.$$eval('[role="tree"] [role="treeitem"][aria-selected="true"]', (items) =>
    items.map((item) => (item as HTMLElement).dataset.path ?? ""),
  );
const pending = (page: Page): Promise<readonly string[]> => seam(page, (s) => s.pending());
/** Put the cursor on a row by clicking it (a click on a file opens it too, which tests ignore). */
const pointAt = async (page: Page, path: string): Promise<void> => {
  await page.click(`[role="treeitem"][data-path="${path}"]`);
  expect(await cursor(page)).toBe(path);
};
/** Put the cursor on a row from the keyboard, by typeahead on its name. */
const typeTo = async (page: Page, name: string): Promise<void> => {
  await focusTree(page);
  await page.keyboard.type(name);
  await page.waitForTimeout(750); // past the typeahead window, so the next keys are not appended
};
/** Time for what must not happen to show itself: nothing on the page says that a key, a drop or a late
 * listing did nothing. The page's files are in memory, so what it does takes a few frames. */
const roomToShow = (page: Page): Promise<void> => page.waitForTimeout(200);
const menuItems = (page: Page): Promise<readonly string[]> =>
  page.$$eval('[role="menu"] [role="menuitem"]', (items) =>
    items.map(
      (item) =>
        `${item.querySelector(".fb-menu-label")?.textContent ?? ""}${(item as HTMLButtonElement).disabled ? " (disabled)" : ""}`,
    ),
  );
/** Once the provider's files are as `want` says. */
const filesSettle = async (page: Page, want: (all: readonly string[]) => boolean): Promise<void> => {
  const all = await poll(() => files(page), want, budget(5_000), 50);
  expect(want(all)).toBe(true);
};
/** Once the provider holds `path`. (An in-page predicate that returns the files' promise would
 * not wait: a promise is truthy.) */
const waitForFile = async (page: Page, path: string): Promise<void> => {
  const all = await poll(
    () => files(page),
    (got) => got.includes(path),
    budget(5_000),
    50,
  );
  expect(all).toContain(path);
};

const ROOT_ROWS = ["agents", "docs", "empty", "src", "locked.md", "notes.txt", "README.md"];

describe.skipIf(!harness.usable)("the file browser", () => {
  test("arrows, Home and End, fold and unfold, and typeahead move the cursor", async () => {
    const page = await harness.open();
    expect(await rows(page)).toEqual(ROOT_ROWS);
    await focusTree(page);
    // Focus alone chooses no row: the tree's top is what applies until a key moves the cursor.
    expect(await cursor(page)).toBeNull();
    await page.keyboard.press("ArrowDown");
    expect(await cursor(page)).toBe("agents");
    await page.keyboard.press("ArrowDown");
    expect(await cursor(page)).toBe("docs");
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector('[data-path="docs/guide.md"]');
    expect(await page.getAttribute('[data-path="docs"]', "aria-expanded")).toBe("true");
    await page.keyboard.press("ArrowRight");
    expect(await cursor(page)).toBe("docs/guide.md");
    await page.keyboard.press("ArrowLeft");
    expect(await cursor(page)).toBe("docs");
    await page.keyboard.press("ArrowLeft");
    expect(await rowsSettle(page, ROOT_ROWS)).toEqual(ROOT_ROWS);
    await page.keyboard.press("End");
    expect(await cursor(page)).toBe("README.md");
    await page.keyboard.press("Home");
    expect(await cursor(page)).toBe("agents");
    await page.keyboard.type("no");
    expect(await cursor(page)).toBe("notes.txt");
    await page.keyboard.press("Enter");
    expect(await seam(page, (s) => s.opened)).toEqual(["notes.txt"]);
  });

  test("Enter folds and unfolds a folder; the open folder's rows are one level deeper", async () => {
    const page = await harness.open();
    await typeTo(page, "src");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-path="src/app.ts"]');
    expect(await rows(page)).toContain("  src/lib");
    await page.keyboard.press("Enter");
    expect(await rowsSettle(page, ROOT_ROWS)).toEqual(ROOT_ROWS);
  });

  test("the context menu: by a right-click and by Shift+F10, with the host's entry", async () => {
    const page = await harness.open();
    await page.click('[data-path="notes.txt"]', { button: "right" });
    expect(await menuItems(page)).toEqual([
      "New file",
      "New folder",
      "New note",
      "Rename",
      "Move to…",
      "Copy",
      "Cut",
      "Paste (disabled)",
      "Copy path",
      "Delete",
      "Host action",
    ]);
    // The first item has the focus, so the menu is driven from the keyboard at once.
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("New file");
    await page.click('[role="menuitem"]:has-text("Host action")');
    expect(await seam(page, (s) => s.hostMenu)).toEqual(["notes.txt"]);
    expect(await page.$('[role="menu"]')).toBeNull();

    await typeTo(page, "README");
    await page.keyboard.press("Shift+F10");
    await page.waitForSelector('[role="menu"]');
    await page.keyboard.press("Escape");
    expect(await page.$('[role="menu"]')).toBeNull();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "tree");
  });

  test("the menu on no row is the top folder's", async () => {
    const page = await harness.open();
    const tree = await page.$('[role="tree"]');
    const box = (await tree!.boundingBox())!;
    await page.mouse.click(box.x + 40, box.y + box.height - 10, { button: "right" });
    expect(await menuItems(page)).toEqual(["New file", "New folder", "New note", "Paste (disabled)"]);
  });

  test("new file from the toolbar: named inline, made, opened", async () => {
    const page = await harness.open();
    await page.click('button[aria-label="New file"]');
    await page.keyboard.type("todo.md");
    await page.keyboard.press("Enter");
    await waitForFile(page, "todo.md");
    expect(await seam(page, (s) => s.opened)).toEqual(["todo.md"]);
    expect(await seam(page, (s) => s.changes)).toEqual([{ type: "created", path: "todo.md", kind: "file" }]);
    await page.waitForSelector('[data-path="todo.md"][aria-selected="true"]');
  });

  test("new folder in a folder, from its menu; a taken name is refused in the field", async () => {
    const page = await harness.open();
    await page.click('[data-path="src"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("New folder")');
    await page.keyboard.type("lib");
    await page.keyboard.press("Enter");
    await page.waitForSelector('.fb-name-error:has-text("src/lib already exists.")');
    await page.keyboard.press("Control+a");
    await page.keyboard.type("more");
    await page.keyboard.press("Enter");
    await waitForFile(page, "src/more/");
    await page.waitForSelector('[data-path="src/more"]');
  });

  test("a path the host refuses is refused in the field or as a notice, and nothing is sent", async () => {
    const page = await harness.open("?checkPath");
    const before = await files(page);
    // A new file.
    await page.click('button[aria-label="New file"]');
    await page.keyboard.type("held.lock");
    await page.keyboard.press("Enter");
    await page.waitForSelector('.fb-name-error:has-text("held.lock is kept")');
    await page.keyboard.press("Escape");
    // A rename, typed as a path too.
    await typeTo(page, "notes");
    await page.keyboard.press("F2");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("src/notes.lock");
    await page.keyboard.press("Enter");
    await page.waitForSelector('.fb-name-error:has-text("src/notes.lock is kept")');
    await page.keyboard.press("Escape");
    expect(await files(page)).toEqual(before);
    // A folder made in the Move to… picker is checked as well.
    await page.click('[data-path="notes.txt"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("Move to…")');
    const dialog = page.locator("dialog.fb-move-dialog");
    await dialog.locator('button[aria-label="New folder"]').click();
    await page.keyboard.type("box.lock");
    await page.keyboard.press("Enter");
    await dialog.locator('.fb-name-error:has-text("box.lock is kept")').waitFor();
    await page.keyboard.press("Escape");
    await dialog.locator('button:has-text("Cancel")').click();
    expect(await files(page)).toEqual(before);
    // A name that is fine is made as ever.
    await page.click('button[aria-label="New file"]');
    await page.keyboard.type("held.txt");
    await page.keyboard.press("Enter");
    await waitForFile(page, "held.txt");
  });

  test("new from a template: its name to start from, and its content", async () => {
    const page = await harness.open();
    await page.click('button[aria-label="New from a template"]');
    await page.click('[role="menuitem"]:has-text("note")');
    const field = page.locator(".fb-name-field input");
    expect(await field.inputValue()).toBe("note.md");
    // The stem is selected, so typing keeps the extension.
    await page.keyboard.type("meeting");
    await page.keyboard.press("Enter");
    await waitForFile(page, "meeting.md");
    expect(await seam(page, (s) => s.read("meeting.md"))).toBe("# Note\n");
  });

  test("F2 renames with the stem selected; a path moves", async () => {
    const page = await harness.open();
    await typeTo(page, "notes");
    await page.keyboard.press("F2");
    expect(
      await page.evaluate(() => {
        const input = document.activeElement as HTMLInputElement;
        return input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);
      }),
    ).toBe("notes");
    await page.keyboard.type("memo");
    await page.keyboard.press("Enter");
    await waitForFile(page, "memo.txt");
    expect(await cursorSettles(page, "memo.txt")).toBe("memo.txt");

    await page.keyboard.press("F2");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("docs/memo.txt");
    await page.keyboard.press("Enter");
    await waitForFile(page, "docs/memo.txt");
    expect(await seam(page, (s) => s.changes)).toEqual([
      { type: "moved", from: "notes.txt", to: "memo.txt" },
      { type: "moved", from: "memo.txt", to: "docs/memo.txt" },
    ]);
    // The cursor followed the file into the folder, which opened.
    expect(await cursorSettles(page, "docs/memo.txt")).toBe("docs/memo.txt");
  });

  test("Escape in the name field cancels", async () => {
    const page = await harness.open();
    await typeTo(page, "notes");
    await page.keyboard.press("F2");
    await page.keyboard.type("other");
    await page.keyboard.press("Escape");
    expect(await page.$(".fb-name-field")).toBeNull();
    expect(await files(page)).toContain("notes.txt");
  });

  test("copy and paste with Ctrl and with Meta (Cmd, Super) alike", async () => {
    const page = await harness.open();
    await typeTo(page, "README");
    await page.keyboard.press("Control+c");
    await page.waitForSelector('.fb-clip:has-text("Copied")');
    await typeTo(page, "docs");
    await page.keyboard.press("Control+v");
    await waitForFile(page, "docs/README.md");

    await typeTo(page, "notes");
    await page.keyboard.press("Meta+c");
    await page.keyboard.press("Meta+v");
    await waitForFile(page, "notes copy.txt");
    expect(await files(page)).toContain("notes.txt");
    expect(await cursorSettles(page, "notes copy.txt")).toBe("notes copy.txt");
  });

  test("cut and paste moves; the cut row is marked until then", async () => {
    const page = await harness.open();
    await typeTo(page, "notes");
    await page.keyboard.press("Control+x");
    await page.waitForSelector('[data-path="notes.txt"].fb-cut');
    await typeTo(page, "src");
    await page.keyboard.press("Control+v");
    await waitForFile(page, "src/notes.txt");
    expect(await files(page)).not.toContain("notes.txt");
    expect(await page.$(".fb-clip")).toBeNull();
  });

  test("Escape clears a cut", async () => {
    const page = await harness.open();
    await typeTo(page, "notes");
    await page.keyboard.press("Control+x");
    await page.waitForSelector(".fb-cut");
    await page.keyboard.press("Escape");
    expect(await page.$(".fb-cut")).toBeNull();
  });

  test("Move to… picks a folder in a picker over the same root", async () => {
    const page = await harness.open();
    await page.click('[data-path="notes.txt"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("Move to…")');
    const dialog = page.locator("dialog.fb-move-dialog");
    await dialog.waitFor();
    await dialog.locator('[role="treeitem"]').first().waitFor();
    // Folders only.
    expect(
      await dialog
        .locator('[role="treeitem"]')
        .evaluateAll((items) => items.map((i) => (i as HTMLElement).dataset.path)),
    ).toEqual(["agents", "docs", "empty", "src"]);
    await dialog.locator('[data-path="empty"]').click();
    await dialog.locator(".fb-move-target:has-text('empty/')").waitFor();
    await dialog.locator('button:has-text("Move here")').click();
    await waitForFile(page, "empty/notes.txt");
    expect(await page.$("dialog.fb-move-dialog")).toBeNull();
  });

  test("Delete asks first; Cancel keeps the file, Delete takes it", async () => {
    const page = await harness.open();
    await typeTo(page, "notes");
    await page.keyboard.press("Delete");
    await page.waitForSelector('dialog.fb-delete-dialog:has-text("Delete notes.txt?")');
    await page.click('dialog button:has-text("Cancel")');
    expect(await files(page)).toContain("notes.txt");

    await focusTree(page);
    await page.keyboard.press("Delete");
    await page.click('dialog button:has-text("Delete")');
    await filesSettle(page, (all) => !all.includes("notes.txt"));
    expect(await seam(page, (s) => s.changes)).toEqual([{ type: "deleted", path: "notes.txt" }]);
    // The cursor moved on to the next row.
    expect(await cursorSettles(page, "README.md")).toBe("README.md");
  });

  test("a folder is deleted with everything in it", async () => {
    const page = await harness.open();
    await typeTo(page, "src");
    await page.keyboard.press("Delete");
    await page.waitForSelector('dialog:has-text("everything in it")');
    await page.click('dialog button:has-text("Delete")');
    await filesSettle(page, (all) => !all.some((p) => p.startsWith("src")));
  });

  test("the host's delete question replaces the browser's", async () => {
    const page = await harness.open("?hostDelete");
    await typeTo(page, "notes");
    await page.keyboard.press("Delete");
    await filesSettle(page, (all) => !all.includes("notes.txt"));
    expect(await page.$("dialog")).toBeNull();
    expect(await seam(page, (s) => s.asked)).toEqual(["notes.txt"]);
  });

  test("a disabled row is not opened, renamed or deleted, and is marked", async () => {
    const page = await harness.open();
    // `force`: Playwright will not click what says it is disabled, and a person can.
    await page.click('[data-path="locked.md"]', { force: true });
    expect(await cursor(page)).toBe("locked.md");
    expect(await seam(page, (s) => s.opened)).toEqual([]);
    expect(await page.getAttribute('[data-path="locked.md"]', "aria-disabled")).toBe("true");
    await page.keyboard.press("F2");
    expect(await page.$(".fb-name-field")).toBeNull();
    await page.keyboard.press("Delete");
    expect(await page.$("dialog")).toBeNull();
    await page.click('[data-path="locked.md"]', { button: "right", force: true });
    expect(await menuItems(page)).toContain("Rename (disabled)");
    expect(await menuItems(page)).toContain("Delete (disabled)");
  });

  test("the host's marks show at the end of their rows", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await pointAt(page, "docs");
    await page.waitForSelector('[data-path="src/app.ts"] .fb-mark.fb-tone-mod:has-text("M")');
    await page.waitForSelector('[data-path="docs/guide.md"] .fb-mark.fb-tone-error:has-text("2")');
    expect(await page.getAttribute('[data-path="src/app.ts"]', "aria-label")).toBe("app.ts, modified");
  });

  test("the address bar: a typed folder becomes the top, a crumb goes back, a typed file is revealed", async () => {
    const page = await harness.open();
    await page.click('button[aria-label="Type a path"]');
    await page.keyboard.type("src/lib");
    await page.keyboard.press("Enter");
    expect(await rowsSettle(page, ["src/lib/deep.ts", "src/lib/util.ts"])).toEqual([
      "src/lib/deep.ts",
      "src/lib/util.ts",
    ]);
    expect(await page.$$eval(".fb-crumb", (crumbs) => crumbs.map((c) => c.textContent))).toEqual([
      "/",
      "src",
      "lib",
    ]);
    await page.click('.fb-crumb:has-text("src")');
    expect(await rowsSettle(page, ["src/lib", "src/app.ts"])).toEqual(["src/lib", "src/app.ts"]);
    await page.click('.fb-crumb:text-is("/")');
    expect(await rowsSettle(page, ROOT_ROWS)).toEqual(ROOT_ROWS);

    await page.click('button[aria-label="Type a path"]');
    await page.keyboard.type("nope/nothing");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[role="alert"]:has-text("nope/nothing does not exist.")');
    await page.keyboard.press("Control+a");
    await page.keyboard.type("src/lib/util.ts");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-path="src/lib/util.ts"][aria-selected="true"]');
    expect(await page.$$eval(".fb-crumb", (crumbs) => crumbs.map((c) => c.textContent))).toEqual([
      "/",
      "src",
      "lib",
    ]);
  });

  test("the root switcher: a read-only root offers nothing that changes it", async () => {
    const page = await harness.open();
    await page.click('button.fb-root:has-text("Workspace")');
    expect(await menuItems(page)).toEqual(["Workspace (disabled)", "Built-in (read-only)"]);
    await page.click('[role="menuitem"]:has-text("Built-in")');
    expect(await rowsSettle(page, ["skills", "setup.script.md"])).toEqual(["skills", "setup.script.md"]);
    expect(await page.$('button[aria-label="New file"]')).toBeNull();
    await page.click('[data-path="setup.script.md"]', { button: "right" });
    expect(await menuItems(page)).toEqual(["Copy", "Copy path", "Host action"]);
  });

  test("the filter narrows what is loaded, keeping the folders that lead to a match", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/lib"]');
    await pointAt(page, "src/lib");
    await page.waitForSelector('[data-path="src/lib/deep.ts"]');
    await pointAt(page, "src/lib"); // fold it again: the filter still finds what was loaded
    await page.fill(".fb-filter", "deep");
    const filtered = ["src", "  src/lib", "    src/lib/deep.ts"];
    expect(await rowsSettle(page, filtered)).toEqual(filtered);
    await page.keyboard.press("Enter");
    expect(await cursor(page)).toBe("src/lib/deep.ts");
    await page.keyboard.press("Escape");
    expect(await page.inputValue(".fb-filter")).toBe("");
  });

  test("an entry decorated read-only opens and copies, but nothing changes it or goes into it", async () => {
    const page = await harness.open("?readOnlyDocs");
    // What would change it is there, disabled; nothing is made in it, and nothing can be pasted.
    const locked = [
      "Rename (disabled)",
      "Move to… (disabled)",
      "Copy",
      "Cut (disabled)",
      "Paste (disabled)",
      "Copy path",
      "Delete (disabled)",
      "Host action",
    ];
    await page.click('[data-path="docs"]', { button: "right" });
    expect(await menuItems(page)).toEqual(locked);
    await page.keyboard.press("Escape");
    // A file only the folder is read-only for is as locked, and still opens.
    await page.click('[data-path="docs"]');
    await page.click('[data-path="docs/guide.md"]');
    expect(await seam(page, (s) => s.opened)).toContain("docs/guide.md");
    await page.click('[data-path="docs/guide.md"]', { button: "right" });
    expect(await menuItems(page)).toEqual(locked);
    await page.keyboard.press("Escape");
    // No key gets round it.
    await page.click('[data-path="docs/guide.md"]');
    for (const key of ["F2", "Delete", "Control+x"]) await page.keyboard.press(key);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("INPUT");
    expect(await page.$("dialog.fb-delete-dialog")).toBeNull();
    expect(await page.$('[data-path="docs/guide.md"].fb-cut')).toBeNull();
    // The cursor's folder is docs: nothing is made there.
    expect(await page.$('button[aria-label="New file"]')).toBeNull();
    expect(await page.$('button[aria-label="New folder"]')).toBeNull();
    // A read-only file in a folder that takes things: the same entries, and New is there.
    await page.click('[data-path="README.md"]', { button: "right" });
    expect(await menuItems(page)).toEqual(["New file", "New folder", "New note", ...locked]);
    await page.keyboard.press("Escape");
  });

  test("a folder decorated fixed stays where it is, and what is in it is changed as anywhere", async () => {
    const page = await harness.open("?fixedDocs");
    await page.click('[data-path="docs"]', { button: "right" });
    const items = await menuItems(page);
    expect(items).toContain("Rename (disabled)");
    expect(items).toContain("Delete (disabled)");
    expect(items).toContain("New file");
    await page.keyboard.press("Escape");
    await page.click('[data-path="docs"]');
    await page.click('[data-path="docs/guide.md"]', { button: "right" });
    const inside = await menuItems(page);
    expect(inside).toContain("Rename");
    expect(inside).toContain("Delete");
    expect(inside).toContain("New file");
    await page.keyboard.press("Escape");
  });

  test("Move to… offers no read-only folder, and moves nothing into one", async () => {
    const page = await harness.open("?readOnlyDocs");
    await page.click('[data-path="notes.txt"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("Move to…")');
    const dialog = page.locator("dialog.fb-move-dialog");
    await dialog.locator('[data-path="docs"]').waitFor();
    expect(await dialog.locator('[data-path="docs"]').getAttribute("aria-disabled")).toBe("true");
    expect(await dialog.locator('[data-path="src"]').getAttribute("aria-disabled")).toBeNull();
    // Chosen anyway, nothing is made there and nothing moves into it: the dialog stays, saying why.
    await dialog.locator('[data-path="docs"]').click({ force: true });
    await dialog.locator(".fb-move-target:has-text('docs/')").waitFor();
    expect(await dialog.locator('button[aria-label="New folder"]').count()).toBe(0);
    await dialog.locator('button:has-text("Move here")').click();
    await dialog
      .locator(".fb-dialog-error", { hasText: "docs is read-only: nothing is moved into it." })
      .waitFor();
    expect(await files(page)).toContain("notes.txt");
    // Another folder takes it.
    await dialog.locator('[data-path="src"]').click();
    await dialog.locator(".fb-move-target:has-text('src/')").waitFor();
    await dialog.locator('button:has-text("Move here")').click();
    await waitForFile(page, "src/notes.txt");
    expect(await files(page)).not.toContain("notes.txt");
  });

  test("the folders a host remembered come in open, and each change of them is reported", async () => {
    const page = await harness.open("?expanded=docs");
    await page.waitForSelector('[data-path="docs"][aria-expanded="true"]');
    expect(await seam(page, (s) => s.expanded.at(-1))).toEqual(["docs"]);
    await page.click('[data-path="src"]');
    await page.waitForSelector('[data-path="src"][aria-expanded="true"]');
    expect(await seam(page, (s) => s.expanded.at(-1))).toEqual(["docs", "src"]);
  });

  test("directories-only mode: folders, and Enter picks one", async () => {
    const page = await harness.open("?mode=directories");
    expect(await rows(page)).toEqual(["agents", "docs", "empty", "src"]);
    expect(await page.$('button[aria-label="New file"]')).toBeNull();
    await typeTo(page, "src");
    await page.keyboard.press("Enter");
    expect(await seam(page, (s) => s.picked)).toEqual(["src"]);
  });

  test("directories-only mode: a folder that is not a pick opens on Enter and on a double-click", async () => {
    const page = await harness.open("?mode=directories&picks=src");
    await typeTo(page, "docs");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-path="docs"][aria-expanded="true"]');
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-path="docs"][aria-expanded="false"]');
    await page.dblclick('[data-path="agents"]');
    await page.waitForSelector('[data-path="agents"][aria-expanded="true"]');
    expect(await seam(page, (s) => s.picked)).toEqual([]);
    // A pick is still a pick.
    await page.dblclick('[data-path="src"]');
    expect(await seam(page, (s) => s.picked)).toEqual(["src"]);
  });
  test("a template's starting name is accepted as it is", async () => {
    const page = await harness.open();
    await page.click('button[aria-label="New from a template"]');
    await page.click('[role="menuitem"]:has-text("note")');
    await page.waitForSelector(".fb-name-field input:focus");
    await page.keyboard.press("Enter");
    await waitForFile(page, "note.md");
    expect(await seam(page, (s) => s.read("note.md"))).toBe("# Note\n");
  });

  test("a refused name, left as it was, closes the field rather than asking again", async () => {
    const page = await harness.open();
    await typeTo(page, "notes");
    await page.keyboard.press("F2");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("README.md");
    await page.keyboard.press("Enter");
    await page.waitForSelector('.fb-name-error:has-text("README.md already exists.")');
    await page.click(".fb-filter");
    await page.waitForSelector(".fb-name-field", { state: "detached" });
    expect(await files(page)).toContain("notes.txt");
  });

  test("Move to…: the picker has the focus, Escape closes it, and the root is a target", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/app.ts"]');
    await page.click('[data-path="src/app.ts"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("Move to…")');
    const dialog = page.locator("dialog.fb-move-dialog");
    await dialog.locator('[role="treeitem"]').first().waitFor();
    expect(
      await page.evaluate(
        () =>
          document.activeElement?.closest("dialog") !== null && document.activeElement?.getAttribute("role"),
      ),
    ).toBe("tree");
    // It starts at the file's own folder.
    await dialog.locator(".fb-move-target:has-text('src/')").waitFor();
    await page.keyboard.press("Escape");
    await page.waitForSelector("dialog.fb-move-dialog", { state: "detached" });
    expect(await files(page)).toContain("src/app.ts");

    await page.click('[data-path="src/app.ts"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("Move to…")');
    await dialog.locator('[role="treeitem"]').first().waitFor();
    await dialog.locator('.fb-crumb:text-is("/")').click();
    await dialog.locator(".fb-move-target:has-text('into /')").waitFor();
    await dialog.locator('button:has-text("Move here")').click();
    await waitForFile(page, "app.ts");
    expect(await files(page)).not.toContain("src/app.ts");
  });

  test("a picker's menu offers only a new folder, the path and the host's entries", async () => {
    const page = await harness.open("?mode=directories");
    await page.click('[data-path="src"]', { button: "right" });
    expect(await menuItems(page)).toEqual(["New folder", "Copy path", "Host action"]);
  });

  test("the host's delete question can say no", async () => {
    const page = await harness.open("?hostDelete=no");
    await typeTo(page, "notes");
    await page.keyboard.press("Delete");
    await page.waitForFunction(
      () => (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.asked.length === 1,
    );
    expect(await files(page)).toContain("notes.txt");
    expect(await seam(page, (s) => s.changes)).toEqual([]);
  });

  test("Collapse all folds every open folder", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/lib"]');
    await pointAt(page, "src/lib");
    await page.waitForSelector('[data-path="src/lib/deep.ts"]');
    await page.click('button[aria-label="Collapse all folders"]');
    expect(await rowsSettle(page, ROOT_ROWS)).toEqual(ROOT_ROWS);
  });

  test("the host's open file is revealed: its folders open and the cursor is on it", async () => {
    const page = await harness.open("?selected=src/lib/util.ts");
    expect(await cursorSettles(page, "src/lib/util.ts")).toBe("src/lib/util.ts");
    expect(await page.getAttribute('[data-path="src/lib/util.ts"]', "class")).toContain("fb-open");
  });

  test("a new generation lists the open folders again", async () => {
    const page = await harness.open();
    await pointAt(page, "docs");
    await page.waitForSelector('[data-path="docs/guide.md"]');
    await seam(page, (s) => s.addFile("docs/added.md"));
    expect(await page.$('[data-path="docs/added.md"]')).toBeNull();
    await seam(page, (s) => s.touch());
    await page.waitForSelector('[data-path="docs/added.md"]');
  });

  test("a folder that could not be read says so until it can", async () => {
    const page = await harness.open();
    await seam(page, (s) => s.failList("docs"));
    await pointAt(page, "docs");
    await page.waitForSelector('[role="alert"]:has-text("docs could not be read just now.")');
    await seam(page, (s) => s.touch());
    await page.waitForSelector('[data-path="docs/guide.md"]');
    await page.waitForSelector('[role="alert"]', { state: "detached" });
  });

  test("a deleted folder's listing is forgotten: a new folder of that name is empty", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/app.ts"]');
    await pointAt(page, "src"); // folded, but listed
    await page.keyboard.press("Delete");
    await page.click('dialog button:has-text("Delete")');
    await page.waitForSelector('[data-path="src"]', { state: "detached" });
    await page.click('button[aria-label="New folder"]');
    await page.keyboard.type("src");
    await page.keyboard.press("Enter");
    await waitForFile(page, "src/");
    await page.fill(".fb-filter", "app");
    expect(await rowsSettle(page, [])).toEqual([]);
  });

  test("a rename out of the tree's top folder takes the top back to the root", async () => {
    const page = await harness.open();
    await page.click('button[aria-label="Type a path"]');
    await page.keyboard.type("src");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-path="src/app.ts"]');
    await pointAt(page, "src/app.ts");
    await page.keyboard.press("F2");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("docs/app.ts");
    await page.keyboard.press("Enter");
    await waitForFile(page, "docs/app.ts");
    expect(await cursorSettles(page, "docs/app.ts")).toBe("docs/app.ts");
    expect(await page.$$eval(".fb-crumb", (crumbs) => crumbs.map((c) => c.textContent))).toEqual(["/"]);
  });

  test("a folder typed into the address bar leaves no row chosen", async () => {
    const page = await harness.open();
    await page.click('button[aria-label="Type a path"]');
    await page.keyboard.type("src/lib");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-path="src/lib/deep.ts"]');
    expect(await cursor(page)).toBeNull();
    await page.keyboard.press("ArrowDown");
    expect(await cursor(page)).toBe("src/lib/deep.ts");
  });
  test("a root chosen from its menu hands the focus to the new root's tree", async () => {
    const page = await harness.open();
    await page.click('button.fb-root:has-text("Workspace")');
    await page.waitForSelector('[role="menuitem"]:has-text("Built-in")');
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-path="skills"]');
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "Files in Built-in",
    );
  });
  test("a root switched while the host shows a file of the old one does not look for it", async () => {
    const page = await harness.open("?selected=src/app.ts");
    await page.waitForSelector('[data-path="src/app.ts"][aria-selected="true"]');
    await page.click('button.fb-root:has-text("Workspace")');
    await page.click('[role="menuitem"]:has-text("Built-in")');
    expect(await rowsSettle(page, ["skills", "setup.script.md"])).toEqual(["skills", "setup.script.md"]);
    expect(await page.$('[role="alert"]')).toBeNull();
    expect(await page.locator('button[aria-label="Collapse all folders"]').isDisabled()).toBe(true);
  });
  test("switching roots with a folder open asks the new root for nothing of the old one's", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/app.ts"]');
    await page.click('button.fb-root:has-text("Workspace")');
    await page.click('[role="menuitem"]:has-text("Built-in")');
    expect(await rowsSettle(page, ["skills", "setup.script.md"])).toEqual(["skills", "setup.script.md"]);
    await roomToShow(page);
    expect(await page.$('[role="alert"]')).toBeNull();

    // The same from a top below the root.
    await page.click('button.fb-root:has-text("Built-in")');
    await page.click('[role="menuitem"]:has-text("Workspace")');
    await page.waitForSelector('[data-path="src"]');
    await page.click('button[aria-label="Type a path"]');
    await page.keyboard.type("src/lib");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-path="src/lib/deep.ts"]');
    await page.click('button.fb-root:has-text("Workspace")');
    await page.click('[role="menuitem"]:has-text("Built-in")');
    expect(await rowsSettle(page, ["skills", "setup.script.md"])).toEqual(["skills", "setup.script.md"]);
    await roomToShow(page);
    expect(await page.$('[role="alert"]')).toBeNull();
  });

  test("a folder that failed to list and is folded again no longer reports its failure", async () => {
    const page = await harness.open();
    await seam(page, (s) => s.failList("docs"));
    await pointAt(page, "docs");
    await page.waitForSelector('[role="alert"]:has-text("docs could not be read just now.")');
    await page.keyboard.press("ArrowLeft");
    await page.waitForSelector('[role="alert"]', { state: "detached" });
  });

  test("a read-only root's folder, with no row chosen, has no menu to open", async () => {
    const page = await harness.open();
    await page.click('button.fb-root:has-text("Workspace")');
    await page.click('[role="menuitem"]:has-text("Built-in")');
    expect(await rowsSettle(page, ["skills", "setup.script.md"])).toEqual(["skills", "setup.script.md"]);
    expect(await page.isDisabled('button[aria-label="Actions for the folder"]')).toBe(true);
    await page.focus('[role="tree"]');
    await page.keyboard.press("Shift+F10");
    await roomToShow(page);
    expect(await page.$(".fb-menu")).toBeNull();
    // A chosen row has its actions.
    await page.keyboard.press("ArrowDown");
    expect(await page.isDisabled('button[aria-label="Actions for skills"]')).toBe(false);
  });

  test("a picker's filter that hides the chosen folder leaves the Move target alone", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/app.ts"]');
    await page.click('[data-path="src/app.ts"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("Move to…")');
    const dialog = page.locator("dialog.fb-move-dialog");
    await dialog.locator(".fb-move-target:has-text('into src/')").waitFor();
    await dialog.locator(".fb-filter").fill("docs");
    await dialog.locator('[data-path="docs"]').waitFor();
    await roomToShow(page);
    expect(await dialog.locator(".fb-move-target").textContent()).toContain("into src/");
  });

  test("a picker renames and deletes nothing from the keyboard", async () => {
    const page = await harness.open("?mode=directories");
    await page.focus('[role="tree"]');
    await page.keyboard.press("ArrowDown");
    expect(await cursor(page)).toBe("agents");
    await page.keyboard.press("F2");
    await page.keyboard.press("Delete");
    await roomToShow(page);
    expect(await page.$(".fb-name-field")).toBeNull();
    expect(await page.$("dialog")).toBeNull();
    expect(await files(page)).toContain("agents/reviewer.subagent.md");
  });

  test("the Move target is the file's folder while the picker is still listing", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/lib"]');
    await pointAt(page, "src/lib");
    await page.waitForSelector('[data-path="src/lib/deep.ts"]');
    await seam(page, (s) => s.hold("list", "*"));
    await page.click('[data-path="src/lib/deep.ts"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("Move to…")');
    const dialog = page.locator("dialog.fb-move-dialog");
    await dialog.waitFor();
    // The picker's listings are held: nothing of its tree is drawn yet.
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("list "),
    );
    expect(await dialog.locator(".fb-move-target").textContent()).toContain("into src/lib/");
    await seam(page, (s) => s.release("list", "*"));
    await dialog.locator('[data-path="src/lib"][aria-selected="true"]').waitFor();
    expect(await dialog.locator(".fb-move-target").textContent()).toContain("into src/lib/");
  });

  test("a root switched while a folder is being listed shows only the new root", async () => {
    const page = await harness.open();
    await seam(page, (s) => s.hold("list", "src"));
    await page.click('[data-path="src"]');
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("list src"),
    );
    await page.click('button.fb-root:has-text("Workspace")');
    await page.click('[role="menuitem"]:has-text("Built-in")');
    expect(await rowsSettle(page, ["skills", "setup.script.md"])).toEqual(["skills", "setup.script.md"]);
    // The old root's listing answers now, into a tree that no longer asks for it.
    await seam(page, (s) => s.release("list", "src"));
    expect(await rowsSettle(page, ["skills", "setup.script.md"])).toEqual(["skills", "setup.script.md"]);
    expect(await page.$('[role="alert"]')).toBeNull();
  });
  test("a move out of a folder no longer shown leaves no ghost for the filter", async () => {
    const page = await harness.open();
    await page.click('button[aria-label="Type a path"]');
    await page.keyboard.type("src");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-path="src/app.ts"]');
    await pointAt(page, "src/app.ts");
    await page.keyboard.press("F2");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("docs/app.ts");
    await page.keyboard.press("Enter");
    await waitForFile(page, "docs/app.ts");
    await page.fill(".fb-filter", "app");
    expect(await rowsSettle(page, ["docs", "  docs/app.ts"])).toEqual(["docs", "  docs/app.ts"]);
  });

  test("a cut from a folded folder, pasted elsewhere, leaves no ghost for the filter", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/app.ts"]');
    await pointAt(page, "src/app.ts");
    await page.keyboard.press("Control+x");
    await pointAt(page, "src");
    await page.keyboard.press("ArrowLeft"); // fold src: its listing stays for the filter
    await page.waitForSelector('[data-path="src/app.ts"]', { state: "detached" });
    await pointAt(page, "notes.txt");
    await page.keyboard.press("Control+v");
    await waitForFile(page, "app.ts");
    await page.fill(".fb-filter", "app");
    expect(await rowsSettle(page, ["app.ts"])).toEqual(["app.ts"]);
  });

  test("a folder made in the Move picker shows in the tree and is told to the host", async () => {
    const page = await harness.open();
    await page.click('[data-path="notes.txt"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("Move to…")');
    const dialog = page.locator("dialog.fb-move-dialog");
    await dialog.locator('[role="treeitem"]').first().waitFor();
    await dialog.locator('button[aria-label="New folder"]').click();
    await page.keyboard.type("archive");
    await page.keyboard.press("Enter");
    await dialog.locator('[data-path="archive"]').waitFor();
    await dialog.locator('button:has-text("Cancel")').click();
    await page.waitForSelector("dialog.fb-move-dialog", { state: "detached" });
    await page.waitForSelector('[role="tree"] [data-path="archive"]');
    expect(await seam(page, (s) => s.changes)).toContainEqual({
      type: "created",
      path: "archive",
      kind: "directory",
    });
  });

  test("a menu's button closes the menu it opened", async () => {
    const page = await harness.open();
    await page.click('button.fb-root:has-text("Workspace")');
    await page.waitForSelector(".fb-menu");
    await page.click('button.fb-root:has-text("Workspace")');
    await roomToShow(page);
    expect(await page.$(".fb-menu")).toBeNull();
    await page.click('button[aria-label="Actions for the folder"]');
    await page.waitForSelector(".fb-menu");
    await page.click('button[aria-label="Actions for the folder"]');
    await roomToShow(page);
    expect(await page.$(".fb-menu")).toBeNull();
  });

  test("Delete waits for the delete it started", async () => {
    const page = await harness.open();
    await pointAt(page, "notes.txt");
    await seam(page, (s) => s.hold("delete", "notes.txt"));
    await page.keyboard.press("Delete");
    const button = page.locator('dialog button:has-text("Delete")');
    await button.click();
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("delete notes.txt"),
    );
    expect(await button.isDisabled()).toBe(true);
    await seam(page, (s) => s.release("delete", "notes.txt"));
    await page.waitForSelector("dialog", { state: "detached" });
    expect(await files(page)).not.toContain("notes.txt");
    expect(await page.$('[role="alert"]')).toBeNull();
  });
  test("a refresh of a folded folder survives opening another", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/app.ts"]');
    await pointAt(page, "src/app.ts");
    await page.keyboard.press("Control+x");
    await pointAt(page, "src");
    await page.keyboard.press("ArrowLeft");
    await page.waitForSelector('[data-path="src/app.ts"]', { state: "detached" });
    await pointAt(page, "notes.txt");
    // The paste's reload re-reads the folded src: hold that read, open another folder meanwhile.
    await seam(page, (s) => s.hold("list", "src"));
    await page.keyboard.press("Control+v");
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("list src"),
    );
    await page.click('[data-path="docs"]');
    await page.waitForSelector('[data-path="docs/guide.md"]');
    await seam(page, (s) => s.release("list", "src"));
    await page.fill(".fb-filter", "app");
    expect(await rowsSettle(page, ["app.ts"])).toEqual(["app.ts"]);
  });

  test("a folder the filter shows inside a folded one opens and lists", async () => {
    const page = await harness.open();
    await pointAt(page, "src");
    await page.waitForSelector('[data-path="src/lib"]');
    await page.keyboard.press("ArrowLeft");
    await page.waitForSelector('[data-path="src/lib"]', { state: "detached" });
    await page.fill(".fb-filter", "lib");
    await page.waitForSelector('[data-path="src/lib"]');
    await page.click('[data-path="src/lib"]');
    await page.fill(".fb-filter", "");
    await page.waitForSelector('[data-path="src/lib/deep.ts"]');
    expect(await page.$(".fb-placeholder")).toBeNull();
  });

  test("a running move keeps its dialog until it answers", async () => {
    const page = await harness.open();
    await page.click('[data-path="notes.txt"]', { button: "right" });
    await page.click('[role="menuitem"]:has-text("Move to…")');
    const dialog = page.locator("dialog.fb-move-dialog");
    await dialog.locator('[data-path="docs"]').click();
    await dialog.locator(".fb-move-target:has-text('into docs/')").waitFor();
    await seam(page, (s) => s.hold("move", "notes.txt"));
    await dialog.locator('button:has-text("Move here")').click();
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("move notes.txt"),
    );
    expect(await dialog.locator('button:has-text("Cancel")').isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.$("dialog.fb-move-dialog")).not.toBeNull();
    await seam(page, (s) => s.release("move", "notes.txt"));
    await page.waitForSelector("dialog.fb-move-dialog", { state: "detached" });
    await waitForFile(page, "docs/notes.txt");
  });
  test("a host's delete question answered after an earlier delete ended still deletes", async () => {
    const page = await harness.open("?hostDelete");
    // The first delete runs (held) while the second is asked; the second's answer (held) comes
    // after the first ended.
    await seam(page, (s) => s.hold("delete", "notes.txt"));
    await seam(page, (s) => s.hold("ask", "README.md"));
    await pointAt(page, "notes.txt");
    await page.keyboard.press("Delete");
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("delete notes.txt"),
    );
    await pointAt(page, "README.md");
    await page.keyboard.press("Delete");
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("ask README.md"),
    );
    await seam(page, (s) => s.release("delete", "notes.txt"));
    await page.waitForFunction(
      () => (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.changes.length === 1,
    );
    await seam(page, (s) => s.release("ask", "README.md"));
    expect(
      await poll(
        () => files(page),
        (all) => !all.includes("README.md"),
      ),
    ).not.toContain("README.md");
  });
  test("a delete the host agrees to while another runs is refused", async () => {
    const page = await harness.open("?hostDelete");
    await seam(page, (s) => s.hold("delete", "notes.txt"));
    await seam(page, (s) => s.hold("ask", "README.md"));
    await pointAt(page, "notes.txt");
    await page.keyboard.press("Delete");
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("delete notes.txt"),
    );
    await pointAt(page, "README.md");
    await page.keyboard.press("Delete");
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("ask README.md"),
    );
    // The answer comes while the first delete still runs.
    await seam(page, (s) => s.release("ask", "README.md"));
    await page.waitForFunction(
      () =>
        !(window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("ask README.md"),
    );
    await seam(page, (s) => s.release("delete", "notes.txt"));
    await page.waitForFunction(
      () => (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.changes.length === 1,
    );
    expect(await files(page)).toContain("README.md");
    expect(await files(page)).not.toContain("notes.txt");
  });
  test("a host's callback ref keeps one handle across a root switch, answering for the new root", async () => {
    const page = await harness.open("?callbackRef");
    await page.waitForSelector('[data-path="src"]');
    const labels = (): Promise<readonly string[]> =>
      seam(page, (s) => s.handle?.controls().map((control) => control.label) ?? []);
    expect(await labels()).toContain("New file");
    const before = await seam(page, (s) => s.refCalls.length);
    await page.click('button.fb-root:has-text("Workspace")');
    await page.click('[role="menuitem"]:has-text("Built-in")');
    await page.waitForSelector('[data-path="skills"]');
    expect(await seam(page, (s) => s.refCalls.length)).toBe(before);
    expect(await labels()).not.toContain("New file");
    expect(await labels()).toContain("Switch root");
  });
  test("a delete that dies lets its dialog go, and says so", async () => {
    const page = await harness.open();
    await seam(page, (s) => s.hold("delete", "notes.txt"));
    await pointAt(page, "notes.txt");
    await page.keyboard.press("Delete");
    await page.click('dialog button:has-text("Delete")');
    await page.waitForFunction(() =>
      (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest.pending().includes("delete notes.txt"),
    );
    await seam(page, (s) => s.dieOnDelete("notes.txt"));
    await seam(page, (s) => s.release("delete", "notes.txt"));
    await page.waitForSelector("dialog.fb-delete-dialog", { state: "detached" });
    await page.waitForSelector('[role="alert"]:has-text("Something went wrong in the file provider.")');
    // The hold was let go: the next delete runs.
    await pointAt(page, "notes.txt");
    await page.keyboard.press("Delete");
    await page.click('dialog button:has-text("Delete")');
    await filesSettle(page, (all) => !all.includes("notes.txt"));
  });
  describe("several rows", () => {
    test("Shift with the arrows selects a range from where it started", async () => {
      const page = await harness.open();
      await pointAt(page, "notes.txt");
      await page.keyboard.press("Shift+ArrowUp");
      await page.keyboard.press("Shift+ArrowUp");
      expect(await selected(page)).toEqual(["src", "locked.md", "notes.txt"]);
      expect(await cursor(page)).toBe("src");
      await page.keyboard.press("Shift+ArrowDown");
      expect(await selected(page)).toEqual(["locked.md", "notes.txt"]);
      // A plain move selects the cursor's row alone again.
      await page.keyboard.press("ArrowDown");
      expect(await selected(page)).toEqual(["notes.txt"]);
    });

    test("Ctrl+click adds a row and takes it away again, without opening it", async () => {
      const page = await harness.open();
      await pointAt(page, "notes.txt");
      const opened = await seam(page, (s) => s.opened.length);
      await page.click('[data-path="README.md"]', { modifiers: ["Control"] });
      expect(await selected(page)).toEqual(["notes.txt", "README.md"]);
      expect(await seam(page, (s) => s.opened.length)).toBe(opened);
      await page.click('[data-path="notes.txt"]', { modifiers: ["Control"] });
      expect(await selected(page)).toEqual(["README.md"]);
    });

    test("Shift+click selects the drawn rows between, an open folder's included", async () => {
      const page = await harness.open();
      await pointAt(page, "src");
      await page.waitForSelector('[data-path="src/app.ts"]');
      await page.click('[data-path="notes.txt"]', { modifiers: ["Shift"] });
      expect(await selected(page)).toEqual(["src", "src/lib", "src/app.ts", "locked.md", "notes.txt"]);
    });

    test("Ctrl+A selects every drawn row, and Escape clears the filter, then the selection", async () => {
      const page = await harness.open();
      await focusTree(page);
      await page.keyboard.press("Control+a");
      expect(await selected(page)).toEqual(await rows(page));
      await page.fill('input[aria-label="Filter the loaded files"]', "o");
      await focusTree(page);
      await page.keyboard.press("Escape");
      expect(await page.inputValue('input[aria-label="Filter the loaded files"]')).toBe("");
      expect((await selected(page)).length).toBeGreaterThan(1);
      await page.keyboard.press("Escape");
      expect((await selected(page)).length).toBe(1);
    });

    test("Delete asks once for every selected row, and deletes them all", async () => {
      const page = await harness.open();
      await pointAt(page, "docs");
      await page.click('[data-path="notes.txt"]', { modifiers: ["Control"] });
      expect(await selected(page)).toEqual(["docs", "notes.txt"]);
      await page.keyboard.press("Delete");
      await page.waitForSelector('dialog.fb-delete-dialog h2:has-text("Delete 2 items?")');
      expect(
        await page.$$eval("dialog .fb-dialog-list li", (items) => items.map((i) => i.textContent)),
      ).toEqual(["docs", "notes.txt"]);
      await page.click('dialog button:has-text("Delete")');
      await page.waitForSelector("dialog.fb-delete-dialog", { state: "detached" });
      const left = await files(page);
      expect(left).not.toContain("notes.txt");
      expect(left.some((path) => path.startsWith("docs"))).toBe(false);
      expect(await seam(page, (s) => s.changes)).toEqual([
        { type: "deleted", path: "docs" },
        { type: "deleted", path: "notes.txt" },
      ]);
    });

    test("a host's delete question is asked once for all of them", async () => {
      const page = await harness.open("?hostDelete");
      await pointAt(page, "notes.txt");
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Delete");
      await poll(
        () => files(page),
        (all) => !all.includes("README.md"),
      );
      expect(await seam(page, (s) => s.asked)).toEqual(["notes.txt,README.md"]);
      expect(await files(page)).not.toContain("notes.txt");
    });

    test("Move to… moves every selected row into the folder", async () => {
      const page = await harness.open();
      await pointAt(page, "notes.txt");
      await page.keyboard.press("Shift+ArrowDown");
      await page.click('[data-path="README.md"]', { button: "right" });
      expect(await selected(page)).toEqual(["notes.txt", "README.md"]);
      await page.click('[role="menuitem"]:has-text("Move to…")');
      const dialog = page.locator("dialog.fb-move-dialog");
      await dialog.locator('h2:has-text("Move 2 items to…")').waitFor();
      await dialog.locator('[data-path="docs"]').click();
      await dialog.locator(".fb-move-target:has-text('into docs/')").waitFor();
      await dialog.locator('button:has-text("Move here")').click();
      await page.waitForSelector("dialog.fb-move-dialog", { state: "detached" });
      await waitForFile(page, "docs/README.md");
      expect(await files(page)).toContain("docs/notes.txt");
      expect(await selected(page)).toEqual(["docs/notes.txt", "docs/README.md"]);
    });

    test("a folder being moved cannot be picked as where it goes", async () => {
      const page = await harness.open();
      await pointAt(page, "docs");
      await page.click('[data-path="src"]', { modifiers: ["Control"] });
      await page.keyboard.press("Shift+F10");
      await page.click('[role="menuitem"]:has-text("Move to…")');
      const dialog = page.locator("dialog.fb-move-dialog");
      await dialog.locator('[data-path="src"][aria-disabled="true"]').waitFor();
      expect(await dialog.locator('[data-path="agents"]').getAttribute("aria-disabled")).toBeNull();
      // Picked anyway, by Enter or Move here: nothing moves, and the dialog says why.
      await dialog.locator('[data-path="src"]').click({ force: true });
      await page.keyboard.press("Enter");
      await dialog.locator('button:has-text("Move here")').click();
      await dialog.locator('[role="alert"]:has-text("src cannot be moved inside itself.")').waitFor();
      const all = await files(page);
      expect(all.some((path) => path.startsWith("src/docs"))).toBe(false);
      expect(all).toContain("docs/guide.md");
    });

    test("Ctrl+X on several rows and Ctrl+V in a folder moves them all", async () => {
      const page = await harness.open();
      await pointAt(page, "notes.txt");
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Control+x");
      await page.waitForSelector('.fb-clip:has-text("Cut 2 items")');
      expect(await page.$$eval(".fb-cut", (items) => items.length)).toBe(2);
      await pointAt(page, "docs");
      await page.keyboard.press("Control+v");
      await waitForFile(page, "docs/notes.txt");
      expect(await files(page)).toContain("docs/README.md");
      expect(await page.$(".fb-clip")).toBeNull();
    });

    test("a delete of three that fails at the second keeps the first deleted and says so", async () => {
      const page = await harness.open();
      await pointAt(page, "docs");
      await page.click('[data-path="README.md"]', { modifiers: ["Control"] });
      await page.click('[data-path="notes.txt"]', { modifiers: ["Control"] });
      await page.click('[data-path="docs"]', { modifiers: ["Control"] });
      await page.click('[data-path="docs"]', { modifiers: ["Control"] });
      expect(await selected(page)).toEqual(["docs", "notes.txt", "README.md"]);
      await seam(page, (s) => s.hold("delete", "notes.txt"));
      await page.keyboard.press("Delete");
      await page.click('dialog button:has-text("Delete")');
      await page.waitForFunction(() =>
        (window as unknown as { fileBrowserTest: Seam }).fileBrowserTest
          .pending()
          .includes("delete notes.txt"),
      );
      expect(await pending(page)).toEqual(["delete notes.txt"]);
      await seam(page, (s) => s.refuse("notes.txt"));
      await seam(page, (s) => s.release("delete", "notes.txt"));
      await page.waitForSelector(
        '[role="alert"]:has-text("Deleted 1 of 3. notes.txt failed: notes.txt is locked.")',
      );
      const left = await files(page);
      expect(left.some((path) => path.startsWith("docs"))).toBe(false);
      expect(left).toContain("notes.txt");
      expect(left).toContain("README.md");
      expect(await cursor(page)).toBe("notes.txt");
    });

    test("Ctrl+click taking the cursor's row away acts on the rows still selected", async () => {
      const page = await harness.open();
      await pointAt(page, "docs");
      await page.click('[data-path="notes.txt"]', { modifiers: ["Control"] });
      await page.click('[data-path="README.md"]', { modifiers: ["Control"] });
      await page.click('[data-path="README.md"]', { modifiers: ["Control"] });
      expect(await selected(page)).toEqual(["docs", "notes.txt"]);
      await page.keyboard.press("Delete");
      await page.waitForSelector('dialog.fb-delete-dialog h2:has-text("Delete 2 items?")');
    });

    test("deleting the first and the last row leaves the cursor on a row between", async () => {
      const page = await harness.open();
      await pointAt(page, "agents");
      await page.click('[data-path="README.md"]', { modifiers: ["Control"] });
      await page.keyboard.press("Delete");
      await page.click('dialog button:has-text("Delete")');
      expect(await cursorSettles(page, "notes.txt")).toBe("notes.txt");
    });

    test("the picker stays single-select", async () => {
      const page = await harness.open("?mode=directories");
      await pointAt(page, "docs");
      await page.click('[data-path="src"]', { modifiers: ["Control"] });
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Control+a");
      expect((await selected(page)).length).toBe(1);
      expect(await page.getAttribute('[role="tree"]', "aria-multiselectable")).toBeNull();
    });

    test("a move of several counts only what moved, so one already there is no progress", async () => {
      const page = await harness.open();
      await pointAt(page, "docs");
      await page.waitForSelector('[data-path="docs/guide.md"]');
      await pointAt(page, "docs/guide.md");
      await page.click('[data-path="notes.txt"]', { modifiers: ["Control"] });
      await seam(page, (s) => s.refuse("notes.txt"));
      await page.keyboard.press("Shift+F10");
      await page.click('[role="menuitem"]:has-text("Move to…")');
      const dialog = page.locator("dialog.fb-move-dialog");
      await dialog.locator(".fb-move-target:has-text('into docs/')").waitFor();
      await dialog.locator('button:has-text("Move here")').click();
      // guide.md is in docs already, and notes.txt is refused: nothing moved, and the dialog stays.
      await dialog
        .locator('[role="alert"]:has-text("Moved 0 of 2. notes.txt failed: notes.txt is locked.")')
        .waitFor();
      expect(await files(page)).toContain("notes.txt");
    });

    test("a delete of six lists five and says how many more", async () => {
      const page = await harness.open();
      await pointAt(page, "agents");
      for (const path of ["docs", "empty", "src", "notes.txt", "README.md"])
        await page.click(`[data-path="${path}"]`, { modifiers: ["Control"] });
      await page.keyboard.press("Delete");
      await page.waitForSelector('dialog.fb-delete-dialog h2:has-text("Delete 6 items?")');
      expect(
        await page.$$eval("dialog .fb-dialog-list li", (items) => items.map((i) => i.textContent)),
      ).toEqual(["agents", "docs", "empty", "src", "notes.txt", "and 1 more"]);
    });

    test("Copy path on several rows copies one path a line", async () => {
      const page = await harness.open();
      await pointAt(page, "notes.txt");
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Shift+F10");
      await page.click('[role="menuitem"]:has-text("Copy path")');
      await poll(
        () => seam(page, (s) => s.copied),
        (copied) => copied.length > 0,
      );
      expect(await seam(page, (s) => s.copied)).toEqual(["notes.txt\nREADME.md"]);
    });
  });

  describe("dragging rows", () => {
    test("dragging a file onto a folder moves it there, selected", async () => {
      const page = await harness.open();
      await page.dragAndDrop('[data-path="notes.txt"]', '[data-path="docs"]');
      await waitForFile(page, "docs/notes.txt");
      expect(await files(page)).not.toContain("notes.txt");
      expect(await seam(page, (s) => s.changes)).toEqual([
        { type: "moved", from: "notes.txt", to: "docs/notes.txt" },
      ]);
      expect(await selected(page)).toEqual(["docs/notes.txt"]);
    });

    test("dragging a row outside the selection moves that row alone", async () => {
      const page = await harness.open();
      await pointAt(page, "notes.txt");
      await page.keyboard.press("Shift+ArrowDown");
      await page.dragAndDrop('[data-path="src"]', '[data-path="docs"]');
      await waitForFile(page, "docs/src/app.ts");
      expect(await files(page)).toEqual(expect.arrayContaining(["notes.txt", "README.md"]));
    });

    test("a drop into the folder the entry is in already does nothing and says nothing", async () => {
      const page = await harness.open();
      const before = await files(page);
      await page.dragAndDrop('[data-path="notes.txt"]', '[data-path="README.md"]');
      await roomToShow(page);
      expect(await files(page)).toEqual(before);
      expect(await page.$(".fb-notice")).toBeNull();
      expect(await seam(page, (s) => s.changes)).toEqual([]);
    });

    test("dragging one of three selected rows moves all three", async () => {
      const page = await harness.open();
      await pointAt(page, "agents");
      await page.click('[data-path="notes.txt"]', { modifiers: ["Control"] });
      await page.click('[data-path="README.md"]', { modifiers: ["Control"] });
      await page.dragAndDrop('[data-path="README.md"]', '[data-path="empty"]');
      await waitForFile(page, "empty/README.md");
      const all = await files(page);
      expect(all).toEqual(expect.arrayContaining(["empty/agents/reviewer.subagent.md", "empty/notes.txt"]));
      expect(all).not.toContain("README.md");
    });

    test("a drop on a file lands in its folder, and one below the rows in the top", async () => {
      const page = await harness.open();
      await pointAt(page, "docs");
      await page.waitForSelector('[data-path="docs/guide.md"]');
      await page.dragAndDrop('[data-path="notes.txt"]', '[data-path="docs/guide.md"]');
      await waitForFile(page, "docs/notes.txt");
      const tree = await page.$('[role="tree"]');
      const box = await tree?.boundingBox();
      if (box === undefined || box === null) throw new Error("the tree has no box");
      await page.dragAndDrop('[data-path="docs/guide.md"]', '[role="tree"]', {
        targetPosition: { x: 40, y: box.height - 8 },
      });
      await waitForFile(page, "guide.md");
    });

    test("holding Ctrl copies instead", async () => {
      const page = await harness.open();
      await page.keyboard.down("Control");
      await page.dragAndDrop('[data-path="notes.txt"]', '[data-path="docs"]');
      await page.keyboard.up("Control");
      await waitForFile(page, "docs/notes.txt");
      expect(await files(page)).toContain("notes.txt");
    });

    test("a folder is no target for itself or its contents, and the host's disabled rows do not drag", async () => {
      const page = await harness.open();
      await pointAt(page, "src");
      await page.waitForSelector('[data-path="src/lib"]');
      const before = await files(page);
      await page.dragAndDrop('[data-path="src"]', '[data-path="src/lib"]');
      await roomToShow(page);
      expect(await files(page)).toEqual(before);
      // Refused before it runs: no move is tried, so none fails.
      expect(await page.$(".fb-notice")).toBeNull();
      expect(await page.$(".fb-drop-target")).toBeNull();
      expect(await page.getAttribute('[data-path="locked.md"]', "draggable")).toBeNull();
      expect(await page.getAttribute('[data-path="notes.txt"]', "draggable")).toBe("true");
    });

    test("resting on a folded folder highlights it and unfolds it", async () => {
      const page = await harness.open();
      await page.hover('[data-path="notes.txt"]');
      await page.mouse.down();
      await page.hover('[data-path="agents"]');
      await page.hover('[data-path="agents"]', { position: { x: 30, y: 6 } });
      await page.waitForSelector('[data-path="agents"].fb-drop-target');
      await page.waitForSelector('[data-path="agents/reviewer.subagent.md"]');
      await page.mouse.up();
      await waitForFile(page, "agents/notes.txt");
    });

    test("a drag from outside (a file from the desktop) gets no highlight and drops nothing", async () => {
      const page = await harness.open();
      const before = await files(page);
      await page.evaluate(() => {
        const row = document.querySelector('[data-path="docs"]');
        const data = new DataTransfer();
        data.items.add(new File(["x"], "outside.txt", { type: "text/plain" }));
        for (const type of ["dragenter", "dragover", "drop"])
          row?.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
      });
      expect(await page.$(".fb-drop-target")).toBeNull();
      await roomToShow(page);
      expect(await files(page)).toEqual(before);
    });

    test("the picker's rows do not drag", async () => {
      const page = await harness.open("?mode=directories");
      await page.waitForSelector('[data-path="docs"]');
      expect(await page.getAttribute('[data-path="docs"]', "draggable")).toBeNull();
    });
  });
});
