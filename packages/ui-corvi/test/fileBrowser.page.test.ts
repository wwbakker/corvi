import { expect, test } from "bun:test";
import type { ActionsSplit } from "@corvi/contracts/config-files";
import type { Locator, Page } from "playwright";
import type { ChangeWireDto } from "@corvi/contracts/api";
import type { LocalStatus } from "@corvi/contracts/integrations/review";
import {
  isChangeRecord,
  type DeletionAssessment,
  type FileContent,
  type FileRootRef,
  type TreeListing,
} from "@corvi/contracts/files";
import { budget, until } from "@corvi/test-support/wait";
import { change, changePage } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, type FakeRequest } from "./page/server.ts";

/**
 * The Files tab's file browser in a real browser: one browser over the change folder and each
 * checkout, a root each; git's letters on what is uncommitted; a text file in the editor that saves
 * against the revision it read, the change's record held read-only, an image shown as one; quick
 * open taking the browser to the file's root; making and renaming; and the tab's own question
 * before a delete. The routes behind it — confinement, git's view of the checkout, the revision
 * check — are the server's (`apps/server/test/fileApi.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("file-browser");

const REPO = "/repos/api";
const withCheckout: ChangeWireDto = {
  ...change,
  checkouts: [{ path: REPO, location: "new", branch: { kind: "change" } }],
};

/** A one-pixel PNG. */
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const trees: Readonly<Record<string, TreeListing>> = {
  "change:": {
    entries: [
      { name: "PLAN.md", path: "PLAN.md", kind: "file" },
      { name: "change.json", path: "change.json", kind: "file" },
    ],
  },
  [`${REPO}:`]: {
    entries: [
      { name: "src", path: "src", kind: "directory" },
      { name: "logo.png", path: "logo.png", kind: "file" },
    ],
  },
  [`${REPO}:src`]: { entries: [{ name: "main.ts", path: "src/main.ts", kind: "file" }] },
};

const files: Readonly<Record<string, FileContent>> = {
  "change:PLAN.md": { _tag: "Text", text: "# Plan\n", revision: "plan-1", bytes: 7 },
  "change:change.json": { _tag: "Text", text: "{}\n", revision: "record-1", bytes: 3 },
  [`${REPO}:src/main.ts`]: { _tag: "Text", text: "export const a = 1;\n", revision: "main-1", bytes: 20 },
  [`${REPO}:logo.png`]: { _tag: "Image", mime: "image/png", base64: PIXEL, bytes: 70 },
};

const clean: LocalStatus = { repo: REPO, name: "api", files: [], unpushed: 0, tracked: true };
let status: LocalStatus = clean;

/** What the server says a delete would lose, and what it finds once the page deletes on that: with a
 * `changed`, the delete is a conflict and that is the answer from then on. */
let deletion: { readonly now: DeletionAssessment; readonly changed?: DeletionAssessment } | null = null;

/** The checkout's top folder as a test has it now, in place of the one in `trees`. */
let checkoutTop: TreeListing | null = null;
const foldersAt = (...folders: readonly string[]): TreeListing => ({
  entries: folders.map((name) => ({ name, path: name, kind: "directory" })),
});

/** Which root a request names, as the fake's tables key it. */
const rootKey = (root: FileRootRef | URLSearchParams): string => {
  if (root instanceof URLSearchParams)
    return root.get("root") === "checkout" ? (root.get("repo") ?? "") : "change";
  return root._tag === "checkout" ? root.repo : "change";
};

/** The review extension's routes and the file API, as the fake server answers them. */
const answer = (request: FakeRequest): unknown => {
  const review = `/api/ext/review/changes/${CHANGE.id}/`;
  if (request.path === `${review}shelves`) return [];
  if (request.path === `${review}local`) return status;
  if (request.path === `${review}local/diff`) return { text: "" };
  if (!request.path.startsWith("/api/files")) return undefined;
  const route = request.path.slice("/api/files".length);
  const body = request.body as { root: FileRootRef; file?: string; from?: string; to?: string } | undefined;
  const root = body?.root !== undefined ? rootKey(body.root) : rootKey(request.search);
  const dir = request.search.get("dir") ?? "";
  if (route === "/list" && root === REPO && dir === "" && checkoutTop !== null) return checkoutTop;
  if (route === "/list") return trees[`${root}:${dir}`] ?? { entries: [] };
  // A file the test made or renamed is there, empty.
  if (route === "/read") {
    return (
      files[`${root}:${request.search.get("file")}`] ?? {
        _tag: "Text",
        text: "",
        revision: "new-1",
        bytes: 0,
      }
    );
  }
  if (route === "/deletion") return deletion?.now;
  if (route === "" && request.method === "DELETE" && deletion !== null) {
    if (deletion.changed) deletion = { now: deletion.changed };
    return request.search.get("revision") === deletion.now.revision
      ? {}
      : Response.json({ error: "src changed since you were asked: nothing was deleted" }, { status: 409 });
  }
  if (route === "/save") return { revision: "saved-1" };
  if (route === "/create") {
    // What is there already is a conflict; where git ignores it, the server says so.
    if (body?.file === "src/main.ts")
      return Response.json({ error: "src/main.ts is there already" }, { status: 409 });
    return body?.file === "ignored.log" ? { file: body.file, ignored: true } : { file: body?.file };
  }
  // The change folder's top-level JSON names are its records', as on the server.
  if ((route === "/move" || route === "/copy") && root === "change" && isChangeRecord(body?.to ?? ""))
    return Response.json({ error: `${body?.to} is a name the change's own records take` }, { status: 400 });
  if (route === "/move" || route === "/copy") return { file: body?.to };
  if (route === "/all") {
    if (root === "change") return { files: ["PLAN.md", "change.json"], truncated: false };
    const top = (checkoutTop?.entries ?? [])
      .filter((entry) => entry.kind === "file")
      .map((entry) => entry.path);
    return { files: [...top, "logo.png", "src/main.ts"], truncated: false };
  }
  return undefined;
};

/** The answers of the change's Files tab, with the change as `shown`. */
const tabAnswers = (shown: ChangeWireDto): Readonly<Record<string, unknown>> => ({
  "/api/changes": [shown],
  [`/api/changes/${CHANGE.id}`]: shown,
  ...changePage(CHANGE.id, CHANGE.title),
  [`/api/changes/${CHANGE.id}/tabs`]: { tabs: [{ id: "review", title: "Files", extension: "review" }] },
});

const openTab = (shown: ChangeWireDto = withCheckout): Promise<Page> =>
  open(`/changes/${CHANGE.id}/review`, { answers: tabAnswers(shown), handle: answer });

const browser = (page: Page): Locator => page.locator(".local .change-files");
const row = (page: Page, path: string): Locator => browser(page).locator(`.fb-tree [data-path="${path}"]`);

/** Switch the browser to the root with this label. */
const switchTo = async (page: Page, label: string): Promise<void> => {
  if ((await browser(page).locator(".fb-root").innerText()).includes(label)) return;
  await browser(page).locator("button.fb-root").click();
  await page.locator('[role="menu"] [role="menuitem"]', { hasText: label }).click();
};

const requests = (route: string, method?: string): FakeRequest[] =>
  fake().requests.filter(
    (r) => r.path === `/api/files${route}` && (method === undefined || r.method === method),
  );

test.skipIf(!usable)(
  "the change folder and a checkout are roots of one browser, and a file opens as what it is",
  async () => {
    const page = await openTab();
    await row(page, "change.json").waitFor();
    expect(await browser(page).locator(".fb-tree [role='treeitem']").allInnerTexts()).toEqual([
      "change.json",
      "PLAN.md",
    ]);

    // The record opens read-only.
    await row(page, "change.json").click();
    await page.locator(".local .viewer.text .cm-content").waitFor();
    expect((await page.locator(".local .viewer-heading-row .summary").innerText()).trim()).toBe("read-only");
    expect(await page.locator(".local .viewer.text .cm-content").getAttribute("contenteditable")).toBe(
      "false",
    );

    // A source file of the checkout opens in the editor, and an edit is saved against the revision it read.
    await switchTo(page, "api");
    await row(page, "src").click();
    await row(page, "src/main.ts").click();
    const editor = page.locator(".local .viewer.text .cm-content");
    await page.waitForFunction(() =>
      (document.querySelector(".local .viewer.text .cm-content")?.textContent ?? "").includes(
        "export const a",
      ),
    );
    await until(async () => (await editor.getAttribute("contenteditable")) === "true", true, budget(10_000));
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("// more");
    await editor.blur();
    await until(async () => requests("/save", "PUT").length > 0, true, budget(10_000));
    expect(requests("/save", "PUT")[0]!.body).toEqual({
      root: { _tag: "checkout", change: CHANGE.id, repo: REPO },
      file: "src/main.ts",
      text: "export const a = 1;\n// more",
      baseRevision: "main-1",
    });

    // An image is shown, with its size.
    await row(page, "logo.png").click();
    await page.locator(".local .image-view figcaption").waitFor();
    expect((await page.locator(".local .image-view figcaption").innerText()).trim()).toBe("1 × 1");
  },
  60_000,
);

test.skipIf(!usable)(
  "a checkout's uncommitted files carry git's letter, and their folders a mark",
  async () => {
    status = {
      ...clean,
      files: [
        { path: "src/main.ts", index: ".", worktree: "M", staged: false, unstaged: true, untracked: false },
        { path: "logo.png", index: "?", worktree: "?", staged: false, unstaged: false, untracked: true },
      ],
    };
    try {
      const page = await openTab();
      await switchTo(page, "api");
      await row(page, "src").click();
      await row(page, "src/main.ts").waitFor();
      expect((await row(page, "src/main.ts").locator(".fb-mark").innerText()).trim()).toBe("M");
      expect(await row(page, "src/main.ts").locator(".fb-mark").getAttribute("class")).toContain(
        "fb-tone-mod",
      );
      expect((await row(page, "logo.png").locator(".fb-mark").innerText()).trim()).toBe("?");
      expect(await row(page, "logo.png").locator(".fb-mark").getAttribute("class")).toContain("fb-tone-add");
      expect((await row(page, "src").locator(".fb-mark").innerText()).trim()).toBe("•");
      expect(await row(page, "src").getAttribute("aria-label")).toBe("src, holds uncommitted changes");
    } finally {
      status = clean;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a changed file's row takes the browser to its checkout and opens the folders to it",
  async () => {
    status = {
      ...clean,
      files: [
        { path: "src/main.ts", index: ".", worktree: "M", staged: false, unstaged: true, untracked: false },
      ],
    };
    try {
      const page = await openTab();
      await row(page, "PLAN.md").waitFor();
      await page.locator(".local .group .file", { hasText: "main.ts" }).first().click();
      await until(
        async () => await row(page, "src/main.ts").getAttribute("aria-selected"),
        "true",
        budget(10_000),
      );
      expect(await browser(page).locator(".fb-root").innerText()).toContain("api");
      expect(await row(page, "src").getAttribute("aria-expanded")).toBe("true");
    } finally {
      status = clean;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a file of the same name in another root is revealed there, and picking it again after switching away comes back",
  async () => {
    checkoutTop = {
      entries: [
        { name: "src", path: "src", kind: "directory" },
        { name: "PLAN.md", path: "PLAN.md", kind: "file" },
      ],
    };
    try {
      const page = await openTab();
      await row(page, "PLAN.md").click();
      await until(
        async () => await row(page, "PLAN.md").getAttribute("aria-selected"),
        "true",
        budget(10_000),
      );
      const goTo = async (): Promise<void> => {
        await page.locator(".local .toolbar button", { hasText: "Go to file…" }).click();
        const dialog = page.locator("dialog.quick-open");
        await page.keyboard.type("PLAN");
        await dialog.locator(".quick-open-list li", { hasText: "api" }).first().click();
        await until(async () => await dialog.isVisible(), false, budget(10_000));
      };
      await goTo();
      await until(
        async () => (await browser(page).locator(".fb-root").innerText()).includes("api"),
        true,
        budget(10_000),
      );
      await until(
        async () => await row(page, "PLAN.md").getAttribute("aria-selected"),
        "true",
        budget(10_000),
      );

      await switchTo(page, "Change folder");
      await row(page, "change.json").waitFor();
      await goTo();
      await until(
        async () => (await browser(page).locator(".fb-root").innerText()).includes("api"),
        true,
        budget(10_000),
      );
      await until(
        async () => await row(page, "PLAN.md").getAttribute("aria-selected"),
        "true",
        budget(10_000),
      );
    } finally {
      checkoutTop = null;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "the open file renamed in the tree is followed to its new name",
  async () => {
    const page = await openTab();
    await switchTo(page, "api");
    await row(page, "src").click();
    await row(page, "src/main.ts").click();
    await page.locator(".local .viewer-path", { hasText: "src/main.ts" }).waitFor();
    await row(page, "src/main.ts").click({ button: "right" });
    await page.locator('[role="menu"] [role="menuitem"]', { hasText: "Rename" }).click();
    const field = browser(page).locator(".fb-name-field input");
    await field.fill("app.ts");
    await field.press("Enter");
    await until(async () => requests("/move").length > 0, true, budget(10_000));
    expect(requests("/move")[0]!.body).toEqual({
      root: { _tag: "checkout", change: CHANGE.id, repo: REPO },
      from: "src/main.ts",
      to: "src/app.ts",
    });
    await until(
      async () => (await page.locator(".local .viewer-path").innerText()).trim(),
      "src/app.ts",
      budget(10_000),
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "open folders are remembered per root, across a switch of root and of tab",
  async () => {
    const page = await openTab();
    await switchTo(page, "api");
    await row(page, "src").click();
    await row(page, "src/main.ts").waitFor();
    await switchTo(page, "Change folder");
    await row(page, "PLAN.md").waitFor();
    await switchTo(page, "api");
    await until(async () => await row(page, "src").getAttribute("aria-expanded"), "true", budget(10_000));

    // Away to another tab and back: the tab is drawn anew, and the folders come back open.
    await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
    await browser(page).waitFor({ state: "detached" });
    await page.locator('.tool-strip .tool-tab[title="Files"]').click();
    await switchTo(page, "api");
    await until(async () => await row(page, "src").getAttribute("aria-expanded"), "true", budget(10_000));
    await row(page, "src/main.ts").waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a repository that leaves the change while the tab is open leaves the browser on the change folder",
  async () => {
    const page = await openTab();
    await switchTo(page, "api");
    await row(page, "src").waitFor();
    // A rename answers with the change as it is now: without the repository.
    const without: ChangeWireDto = {
      ...change,
      title: "Renamed",
      checkouts: [],
      revision: (change.revision ?? 0) + 1,
    };
    fake().override({
      answers: tabAnswers(without),
      handle: (request) =>
        request.method === "PATCH" && request.path === `/api/changes/${CHANGE.id}`
          ? without
          : answer(request),
    });
    await page.locator(".change-bar button", { hasText: "Actions" }).click();
    await page.getByRole("button", { name: "Rename change" }).click();
    await page.locator(".change-bar input.subject").fill("Renamed");
    await page.keyboard.press("Enter");
    await page.locator(".change-bar .change-name", { hasText: "Renamed" }).waitFor();
    // What the browser shows, decorates and opens is the change folder's.
    await row(page, "change.json").waitFor();
    expect(await browser(page).locator(".fb-root").innerText()).toContain("Change folder");
    await row(page, "change.json").click({ button: "right" });
    expect(await page.locator('[role="menu"] [role="menuitem"]', { hasText: "Rename" }).isDisabled()).toBe(
      true,
    );
    await page.keyboard.press("Escape");
    await row(page, "PLAN.md").click();
    await page.locator(".local .viewer-path", { hasText: "PLAN.md" }).waitFor();
    expect(requests("/read").at(-1)?.search.get("root")).toBe("change");
  },
  60_000,
);

test.skipIf(!usable)(
  "the change's records and shelves are offered nothing the server would refuse",
  async () => {
    const page = await openTab();
    /** The menu's entries, each with whether it can be used. */
    const menu = (): Promise<readonly string[]> =>
      page.$$eval('[role="menu"] [role="menuitem"]', (items) =>
        items.map(
          (item) =>
            `${item.querySelector(".fb-menu-label")?.textContent ?? ""}${(item as HTMLButtonElement).disabled ? " (disabled)" : ""}`,
        ),
      );
    await row(page, "change.json").click({ button: "right" });
    const items = await menu();
    // What would change it is there, and says it cannot be used.
    expect(items).toEqual(
      expect.arrayContaining([
        "Rename (disabled)",
        "Move to… (disabled)",
        "Cut (disabled)",
        "Delete (disabled)",
      ]),
    );
    // Copied beside the records it would take a record's name: the page says so, and asks nothing
    // of the server.
    await page.locator('[role="menu"] [role="menuitem"]', { hasText: /^Copy/ }).first().click();
    await row(page, "PLAN.md").click();
    const copies = requests("/copy", "POST").length;
    await page.keyboard.press("Control+v");
    await browser(page)
      .locator(".fb-notice-error", { hasText: "change copy.json is a name the change's own records take" })
      .waitFor();
    expect(requests("/copy", "POST").length).toBe(copies);
    // A folder named as the shelves is refused in its field, with nothing sent.
    const creates = requests("/create", "POST").length;
    await browser(page).locator('button[aria-label="New folder"]').click();
    await page.keyboard.type("shelves");
    await page.keyboard.press("Enter");
    await browser(page)
      .locator('.fb-name-error:has-text("shelves is where the change keeps its shelves")')
      .waitFor();
    await page.keyboard.press("Escape");
    expect(requests("/create", "POST").length).toBe(creates);
    // It still opens, read-only.
    await row(page, "change.json").click();
    await page.locator(".local .viewer-path", { hasText: "change.json" }).waitFor();
    expect((await page.locator(".local .viewer-heading-row .summary").innerText()).trim()).toBe("read-only");
    // An ordinary file of the change folder is renamed and deleted as before.
    await row(page, "PLAN.md").click({ button: "right" });
    expect(await menu()).toEqual(expect.arrayContaining(["Rename", "Delete"]));
  },
  60_000,
);

test.skipIf(!usable)(
  "Go to file finds a file across the change by part of its name, and the browser goes to it",
  async () => {
    const page = await openTab();
    await row(page, "PLAN.md").waitFor();
    await page.locator(".local .toolbar button", { hasText: "Go to file…" }).click();
    const dialog = page.locator("dialog.quick-open");
    await dialog.locator(".quick-open-list li", { hasText: "src/main.ts" }).waitFor();
    await page.keyboard.type("mn");
    expect((await dialog.locator(".quick-open-list li").first().innerText()).replace(/\s+/g, " ")).toBe(
      "src/main.ts api",
    );
    await page.keyboard.press("Enter");
    await page.waitForFunction(() =>
      (document.querySelector(".local .viewer.text .cm-content")?.textContent ?? "").includes(
        "export const a",
      ),
    );
    expect(await dialog.isVisible()).toBe(false);
    // The browser switched to the checkout and opened the folder to it.
    await until(
      async () => await row(page, "src/main.ts").getAttribute("aria-selected"),
      "true",
      budget(10_000),
    );
    expect(await browser(page).locator(".fb-root").innerText()).toContain("api");
    // The person can still switch away from the file's root.
    await switchTo(page, "Change folder");
    await row(page, "PLAN.md").waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "New file makes a file in the folder looked at and opens it; Rename in the heading moves it",
  async () => {
    const page = await openTab();
    await switchTo(page, "api");
    await row(page, "src").click();
    await row(page, "src/main.ts").waitFor();

    await browser(page).locator('button[aria-label="New file"]').click();
    const field = browser(page).locator(".fb-name-field input");
    // A name that is taken is said by the field, which stays open to try again.
    await field.fill("main.ts");
    await field.press("Enter");
    await browser(page).locator(".fb-name-error", { hasText: "already exists" }).waitFor();
    await field.fill("util.ts");
    await field.press("Enter");
    await until(async () => requests("/create").length >= 2, true, budget(10_000));
    expect(requests("/create").at(-1)!.body).toEqual({
      root: { _tag: "checkout", change: CHANGE.id, repo: REPO },
      file: "src/util.ts",
      kind: "file",
    });
    await until(
      async () => (await page.locator(".local .viewer-path").innerText()).trim(),
      "src/util.ts",
      budget(10_000),
    );

    // The heading's Rename keeps git mv on offer.
    await page.locator(".local .viewer-rename-button").click();
    const rename = page.locator('.local .viewer-heading .name-field input[aria-label="New path"]');
    await page.keyboard.type("helpers");
    expect(await rename.inputValue()).toBe("src/helpers.ts");
    await page.locator(".local .viewer-heading .name-field-git input").check();
    await rename.press("Enter");
    await until(async () => requests("/move").length > 0, true, budget(10_000));
    expect(requests("/move")[0]!.body).toEqual({
      root: { _tag: "checkout", change: CHANGE.id, repo: REPO },
      from: "src/util.ts",
      to: "src/helpers.ts",
      git: true,
    });
    await until(
      async () => (await page.locator(".local .viewer-path").innerText()).trim(),
      "src/helpers.ts",
      budget(10_000),
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a new file where git ignores it is made, and the pane says the tree will not list it",
  async () => {
    const page = await openTab();
    await switchTo(page, "api");
    await row(page, "src").waitFor();
    await browser(page).locator('button[aria-label="New file"]').click();
    const field = browser(page).locator(".fb-name-field input");
    await field.fill("ignored.log");
    await field.press("Enter");
    await page.locator(".local .notice", { hasText: "git ignores it there" }).waitFor();
    expect((await page.locator(".local .notice").innerText()).trim()).toBe(
      "ignored.log: git ignores it there, so the tree does not list it",
    );
  },
  60_000,
);

const deletes = (): FakeRequest[] => fake().requests.filter((r) => r.method === "DELETE");

test.skipIf(!usable)(
  "a folder's Delete names what is lost, refuses when that changed, and leaves the file shown from it",
  async () => {
    const asked: DeletionAssessment = {
      file: "src",
      kind: "folder",
      files: 30,
      lost: [
        { path: "src/main.ts", reason: "modified" },
        { path: "src/node_modules/", reason: "ignored" },
      ],
      lostCount: 2,
      revision: "first",
    };
    deletion = {
      now: asked,
      changed: {
        ...asked,
        lost: [...asked.lost, { path: "src/new.ts", reason: "untracked" }],
        lostCount: 3,
        revision: "second",
      },
    };
    try {
      const page = await openTab();
      await switchTo(page, "api");
      await row(page, "src").click();
      await row(page, "src/main.ts").click();
      await page.locator(".local .viewer.text .cm-content").waitFor();

      const dialog = page.locator("dialog.delete-path");
      const ask = async (): Promise<void> => {
        await row(page, "src").click({ button: "right" });
        await page.locator('[role="menu"] [role="menuitem"]', { hasText: "Delete" }).click();
        await dialog.locator(".lost-paths li", { hasText: "src/node_modules/" }).waitFor();
      };
      await ask();
      expect(await dialog.locator(".lost-path").allInnerTexts()).toEqual([
        "src/main.ts",
        "src/node_modules/",
      ]);
      // Enter on the question as it opens is not a yes.
      await page.keyboard.press("Enter");
      await until(async () => await dialog.count(), 0, budget(10_000));
      expect(deletes()).toEqual([]);

      // Something changed since the question: nothing is deleted, and the browser says so.
      await ask();
      await dialog.locator("button.danger", { hasText: "Delete for good" }).click();
      await browser(page).locator(".fb-notice-error", { hasText: "nothing was deleted" }).waitFor();
      expect(await page.locator(".local .viewer-path").count()).toBe(1);

      // Asked again, the question names what is lost now; yes deletes on that answer.
      await ask();
      await dialog.locator(".lost-path", { hasText: "src/new.ts" }).waitFor();
      checkoutTop = foldersAt("docs");
      await dialog.locator("button.danger", { hasText: "Delete for good" }).click();
      await until(async () => await dialog.count(), 0, budget(10_000));
      expect(
        deletes().map((r) => [r.search.get("repo"), r.search.get("file"), r.search.get("revision")]),
      ).toEqual([
        [REPO, "src", "first"],
        [REPO, "src", "second"],
      ]);
      await page.locator(".local .notice", { hasText: "src is deleted" }).waitFor();
      await row(page, "docs").waitFor();
      expect(await row(page, "src/main.ts").count()).toBe(0);
      expect(await page.locator(".local .viewer-path").count()).toBe(0);
    } finally {
      deletion = null;
      checkoutTop = null;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "an open file is deleted from its heading, and the change's record is not offered it",
  async () => {
    deletion = {
      now: {
        file: "PLAN.md",
        kind: "file",
        files: 1,
        lost: [{ path: "PLAN.md", reason: "not-in-git" }],
        lostCount: 1,
        revision: "plan",
      },
    };
    try {
      const page = await openTab();
      await row(page, "change.json").click();
      await page.locator(".local .viewer-path", { hasText: "change.json" }).waitFor();
      expect(await page.locator(".local .viewer-delete-button").count()).toBe(0);

      await row(page, "PLAN.md").click();
      await page.locator(".local .viewer-delete-button").click();
      const dialog = page.locator("dialog.delete-path");
      await dialog.locator("p", { hasText: "this cannot be undone" }).waitFor();
      await dialog.locator("button.danger", { hasText: "Delete for good" }).click();
      await until(async () => await page.locator(".local .viewer-path").count(), 0, budget(10_000));
      expect(await dialog.count()).toBe(0);
      // The change folder is its own root.
      expect(deletes().map((r) => [r.search.get("root"), r.search.get("file")])).toEqual([
        ["change", "PLAN.md"],
      ]);
    } finally {
      deletion = null;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a finished change's files and folders are shown with nothing that would change them",
  async () => {
    const page = await openTab({
      ...withCheckout,
      state: "Completed",
      completedAt: "2026-12-02T09:00:00.000Z",
    });
    await switchTo(page, "api");
    await row(page, "src").click();
    await row(page, "src/main.ts").click();
    await page.locator(".local .viewer-path", { hasText: "src/main.ts" }).waitFor();
    expect(await browser(page).locator(".fb-read-only").count()).toBe(1);
    expect(await browser(page).locator('button[aria-label="New file"]').count()).toBe(0);
    expect(await page.locator(".local .viewer-action").count()).toBe(0);
    await row(page, "src/main.ts").click({ button: "right" });
    const items = await page.locator('[role="menu"] [role="menuitem"]').allInnerTexts();
    expect(items.some((item) => /Rename|Delete|Move/.test(item))).toBe(false);
  },
  60_000,
);

test.skipIf(!usable)(
  "a checkout that still has .corvi/actions/ says so, and moves it apart on one click",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/review`, {
      answers: tabAnswers(withCheckout),
      handle: (request) => {
        if (request.path !== "/api/config/actions-folder") return answer(request);
        if (request.method === "GET") {
          // Until it is moved, the folder is there.
          const moved = fake().requests.some(
            (one) => one.path === "/api/config/actions-folder" && one.method === "POST",
          );
          return { present: !moved };
        }
        return {
          moved: [{ from: "actions/test.script.md", to: "scripts/test.script.md" }],
          left: [],
        } satisfies ActionsSplit;
      },
    });
    const line = page.locator(".local .actions-folder");
    // The change folder is no checkout: nothing to say there.
    await row(page, "change.json").waitFor();
    expect(await line.count()).toBe(0);

    await switchTo(page, "api");
    await line.locator("button", { hasText: "Move them" }).click();
    await line.filter({ hasText: "Moved 1 file into scripts/ and prompts/." }).waitFor();
    const posts = fake().requests.filter(
      (request) => request.path === "/api/config/actions-folder" && request.method === "POST",
    );
    expect(posts.map((request) => request.body)).toEqual([
      { root: { _tag: "checkout", change: CHANGE.id, repo: REPO } },
    ]);
    // Moved, the folder is gone, and so is the offer once the page has asked again.
    await line.locator("button").waitFor({ state: "detached" });
  },
  60_000,
);

test.skipIf(!usable)(
  "renaming a skill's folder in a checkout's .corvi/ rewrites its name, and says so",
  async () => {
    checkoutTop = foldersAt(".corvi");
    try {
      const skillText = "---\nname: review\ndescription: Reviews.\n---\n";
      const page = await open(`/changes/${CHANGE.id}/review`, {
        answers: tabAnswers(withCheckout),
        handle: (request) => {
          const dir = request.search.get("dir");
          const file = request.search.get("file");
          if (request.path === "/api/files/list" && dir === ".corvi")
            return { entries: [{ name: "review", path: ".corvi/review", kind: "directory" }] };
          if (
            request.path === "/api/files/read" &&
            (file === ".corvi/review/SKILL.md" || file === ".corvi/check/SKILL.md")
          )
            return { _tag: "Text", text: skillText, revision: "skill-1", bytes: skillText.length };
          if (request.path === "/api/config/references") return { references: [] };
          if (request.path === "/api/config/move") return { file: ".corvi/check", rewritten: 0 };
          if (request.path === "/api/files/save") return { revision: "skill-2" };
          if (request.path === "/api/config/index")
            return {
              files: [],
              skills: [{ path: ".corvi/review", id: "review", name: "review", key: "repository:api:review" }],
            };
          return answer(request);
        },
      });
      await switchTo(page, "api");
      await row(page, ".corvi").click();
      const skill = row(page, ".corvi/review");
      await until(async () => skill.locator("svg title").count(), 1, budget(10_000));
      await skill.click({ button: "right" });
      await page.locator('[role="menu"] [role="menuitem"]', { hasText: "Rename" }).click();
      const field = browser(page).locator(".fb-name-field input");
      await field.fill("check");
      await field.press("Enter");
      await until(async () => requests("/save", "PUT").length > 0, true, budget(10_000));
      expect(requests("/save", "PUT")[0]!.body).toEqual({
        root: { _tag: "checkout", change: CHANGE.id, repo: REPO },
        file: ".corvi/check/SKILL.md",
        text: skillText.replace("name: review", "name: check"),
        baseRevision: "skill-1",
      });
      await page.locator('p[role="status"]', { hasText: "Renamed the skill to check" }).waitFor();
    } finally {
      checkoutTop = null;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a skill in a checkout's .corvi/ is one item that opens its SKILL.md, and Import skill… is offered beside it",
  async () => {
    checkoutTop = foldersAt(".corvi");
    try {
      const skillText = "---\nname: review\ndescription: Reviews.\n---\n";
      const page = await open(`/changes/${CHANGE.id}/review`, {
        answers: tabAnswers(withCheckout),
        handle: (request) => {
          const dir = request.search.get("dir");
          if (request.path === "/api/files/list" && dir === ".corvi")
            return { entries: [{ name: "review", path: ".corvi/review", kind: "directory" }] };
          if (request.path === "/api/files/list" && dir === ".corvi/review")
            return { entries: [{ name: "SKILL.md", path: ".corvi/review/SKILL.md", kind: "file" }] };
          if (request.path === "/api/files/read" && request.search.get("file") === ".corvi/review/SKILL.md")
            return { _tag: "Text", text: skillText, revision: "skill-1", bytes: skillText.length };
          if (request.path === "/api/config/index")
            return {
              files: [],
              skills: [
                {
                  path: ".corvi/review",
                  id: "review",
                  name: "review",
                  key: "repository:api:review",
                  description: "Reviews.",
                },
              ],
            };
          if (request.path === "/api/config/skills/importable")
            return {
              skills: [
                { folder: "/home/u/.claude/skills", folderLabel: "~/.claude/skills", name: "summarize" },
              ],
            };
          return answer(request);
        },
      });
      await switchTo(page, "api");
      await row(page, ".corvi").click();
      const skill = row(page, ".corvi/review");
      await skill.waitFor({ timeout: budget(10_000) });
      await until(async () => skill.locator("svg title").count(), 1, budget(10_000));
      await skill.click();
      await until(
        async () => requests("/read").some((one) => one.search.get("file") === ".corvi/review/SKILL.md"),
        true,
        budget(10_000),
      );

      // Inside a skill: neither a new file of the configuration nor an import.
      await skill.click({ button: "right" });
      const items = (): Promise<string[]> =>
        page.locator('[role="menu"] [role="menuitem"]').allTextContents();
      await page.locator('[role="menu"]').waitFor();
      expect((await items()).some((item) => /Import skill|New skill/.test(item))).toBe(false);
      await page.keyboard.press("Escape");

      await row(page, ".corvi").click({ button: "right" });
      await page.locator('[role="menu"] [role="menuitem"]', { hasText: "Import skill…" }).click();
      const dialog = page.locator("dialog.import-skills-dialog");
      await dialog.locator("legend", { hasText: "~/.claude/skills" }).waitFor({ timeout: budget(10_000) });
      expect(await dialog.locator("h3").innerText()).toContain("api/.corvi");
    } finally {
      checkoutTop = null;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a checkout's docs/ decision opens the principles editor, and renamed out of docs/ is moved as a plain file once what names it is asked",
  async () => {
    checkoutTop = foldersAt("docs", "src");
    try {
      const principle = "---\nsummary: Simpler is better.\npriority: 1\ncontext: Now.\n---\n";
      const decision =
        "---\nsummary: Plain files on disk.\nfrom:\n  - id: simplicity\n    because: No database.\ncontext: Now.\n---\n";
      const texts: Readonly<Record<string, string>> = {
        "docs/principles/simplicity.principle.md": principle,
        "docs/principles/files.decision.md": decision,
      };
      const page = await open(`/changes/${CHANGE.id}/review`, {
        answers: tabAnswers(withCheckout),
        handle: (request) => {
          const dir = request.search.get("dir");
          const checkout = request.search.get("root") === "checkout";
          if (request.path === "/api/files/list" && dir === "docs")
            return { entries: [{ name: "principles", path: "docs/principles", kind: "directory" }] };
          if (request.path === "/api/files/list" && dir === "docs/principles")
            return {
              entries: Object.keys(texts).map((path) => ({
                name: path.slice("docs/principles/".length),
                path,
                kind: "file",
              })),
            };
          const file = request.search.get("file") ?? "";
          if (request.path === "/api/files/read" && texts[file] !== undefined)
            return { _tag: "Text", text: texts[file], revision: `${file}-1`, bytes: texts[file].length };
          if (request.path === "/api/config/index")
            return {
              files: checkout
                ? Object.keys(texts).map((path) => {
                    const id = path.slice("docs/".length).replace(/\.(principle|decision)\.md$/, "");
                    return {
                      path,
                      type: path.endsWith(".principle.md") ? "principle" : "decision",
                      id,
                      key: `repository:api:${id}`,
                    };
                  })
                : [],
              skills: [],
            };
          if (request.path === "/api/config/references") return { references: [] };
          return answer(request);
        },
      });
      await switchTo(page, "api");
      await row(page, "docs").click();
      await row(page, "docs/principles").click();
      await row(page, "docs/principles/files.decision.md").click();
      // The tree, with the decision under its principle, beside its card.
      const tree = page.locator(".principles-tree");
      await tree.locator(".principles-row.open", { hasText: "files" }).waitFor({ timeout: budget(10_000) });
      expect(await tree.locator(".principles-row .principles-name").allInnerTexts()).toEqual([
        "simplicity",
        "files",
      ]);

      // Out of docs/: asked what names it (nothing here), then moved by the file API, not the
      // configuration's, which could not follow it.
      await page.locator(".viewer-rename-button").click();
      await page.getByLabel("New path").fill("src/files.decision.md");
      await page.getByRole("button", { name: "Rename", exact: true }).click();
      await until(async () => requests("/move").length, 1, budget(10_000));
      expect(requests("/move")[0]?.body).toMatchObject({
        from: "docs/principles/files.decision.md",
        to: "src/files.decision.md",
      });
      const asked = fake().requests.filter((one) => one.path === "/api/config/references");
      expect(asked.at(-1)?.search.get("to")).toBeNull();
      expect(fake().requests.some((one) => one.path === "/api/config/move")).toBe(false);
    } finally {
      checkoutTop = null;
    }
  },
  60_000,
);
