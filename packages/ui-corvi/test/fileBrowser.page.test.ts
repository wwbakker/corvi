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
 * The Files tab's file browser in a real browser: the change folder as one tree, each checkout a
 * directory in it and a root of its own on the server; git's letters on what is uncommitted; a text file in the editor that saves
 * against the revision it read, the change's record held read-only, an image shown as one; quick
 * open revealing the file in the tree; making and renaming; and the tab's own question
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
  [`/api/changes/${CHANGE.id}/tabs`]: {
    tabs: [{ id: "review", title: "Files", extension: "review", layout: "full" }],
  },
});

/** The left side's tab with this name: the page opens on Git. */
const listTab = (page: Page, name: "Git" | "Files"): Locator =>
  page.locator(".local").getByRole("tab", { name, exact: true });

const openTab = async (
  shown: ChangeWireDto = withCheckout,
  handle: (request: FakeRequest) => unknown = answer,
): Promise<Page> => {
  const page = await open(`/changes/${CHANGE.id}/review`, { answers: tabAnswers(shown), handle });
  await listTab(page, "Files").click();
  return page;
};

const browser = (page: Page): Locator => page.locator(".local .change-files");
const row = (page: Page, path: string): Locator => browser(page).locator(`.fb-tree [data-path="${path}"]`);

/** Open the checkout's directory in the tree, when it is not. */
const openRepo = async (page: Page): Promise<void> => {
  const api = row(page, "api");
  await api.waitFor();
  if ((await api.getAttribute("aria-expanded")) !== "true") await api.click();
  await until(async () => await api.getAttribute("aria-expanded"), "true", budget(10_000));
};

const requests = (route: string, method?: string): FakeRequest[] =>
  fake().requests.filter(
    (r) => r.path === `/api/files${route}` && (method === undefined || r.method === method),
  );

test.skipIf(!usable)(
  "a checkout is a directory of the change folder, and a file opens as what it is",
  async () => {
    const page = await openTab();
    await row(page, "change.json").waitFor();
    expect(await browser(page).locator(".fb-tree [role='treeitem']").allInnerTexts()).toEqual([
      "api",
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
    await openRepo(page);
    await row(page, "api/src").click();
    await row(page, "api/src/main.ts").click();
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
    await row(page, "api/logo.png").click();
    await page.locator(".local .image-view figcaption").waitFor();
    expect((await page.locator(".local .image-view figcaption").innerText()).trim()).toBe("1 × 1");
  },
  60_000,
);

test.skipIf(!usable)(
  "an edit saved while another save is on its way waits for it, and is not taken for a change on disk",
  async () => {
    const landing = Promise.withResolvers<void>();
    let revision = "main-1";
    let saves = 0;
    const page = await openTab(withCheckout, async (request) => {
      if (request.path !== "/api/files/save") return answer(request);
      const base = (request.body as { readonly baseRevision?: string }).baseRevision;
      saves += 1;
      if (saves === 1) await landing.promise;
      if (base !== revision) return Response.json({ error: "src/main.ts changed" }, { status: 409 });
      revision = `saved-${saves}`;
      return { revision };
    });
    await openRepo(page);
    await row(page, "api/src").click();
    await row(page, "api/src/main.ts").click();
    const content = page.locator(".local .viewer.text .cm-content");
    await content.filter({ hasText: "export const a" }).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("// one");
    // Leaving the editor saves at once; back in it, more is typed and left again.
    await content.blur();
    await until(async () => saves, 1, budget(10_000));
    await content.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" two");
    await content.blur();
    landing.resolve();
    await until(async () => saves, 2, budget(10_000));
    const summary = page.locator(".local .viewer-heading-row .summary");
    await until(async () => (await summary.innerText()).trim(), "", budget(10_000));
    expect(requests("/save").at(-1)?.body).toMatchObject({ baseRevision: "saved-1" });
    expect((requests("/save").at(-1)?.body as { readonly text: string }).text).toContain("// one two");
    expect(await page.locator(".stale-banner").count()).toBe(0);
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
      await openRepo(page);
      await row(page, "api/src").click();
      await row(page, "api/src/main.ts").waitFor();
      expect((await row(page, "api/src/main.ts").locator(".fb-mark").innerText()).trim()).toBe("M");
      expect(await row(page, "api/src/main.ts").locator(".fb-mark").getAttribute("class")).toContain(
        "fb-tone-mod",
      );
      expect((await row(page, "api/logo.png").locator(".fb-mark").innerText()).trim()).toBe("?");
      expect(await row(page, "api/logo.png").locator(".fb-mark").getAttribute("class")).toContain(
        "fb-tone-add",
      );
      expect((await row(page, "api/src").locator(".fb-mark").innerText()).trim()).toBe("•");
      expect(await row(page, "api/src").getAttribute("aria-label")).toBe("src, holds uncommitted changes");
      expect((await row(page, "api").locator(".fb-mark").innerText()).trim()).toBe("•");
    } finally {
      status = clean;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "Git and Files are tabs of the left side, by click and by arrow key, and a changed file picked in Git is revealed in Files",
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
      expect(await page.locator('.local [role="tabpanel"] .group').count()).toBe(0);
      await listTab(page, "Files").press("ArrowLeft");
      expect(await listTab(page, "Git").getAttribute("aria-selected")).toBe("true");
      expect(await browser(page).count()).toBe(0);

      await page.locator(".local .group .file", { hasText: "main.ts" }).first().click();
      await page.locator(".local .diff-pane .diff, .local .diff-pane .hint").first().waitFor();
      await listTab(page, "Git").press("ArrowRight");
      await until(
        async () => await row(page, "api/src/main.ts").getAttribute("aria-selected"),
        "true",
        budget(10_000),
      );
      expect(await row(page, "api/src").getAttribute("aria-expanded")).toBe("true");
      // The right side still has the diff: the tab is the list's alone.
      expect(await page.locator(".local .viewer").count()).toBe(0);
    } finally {
      status = clean;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "what the Files tab showed is there again after another view, and after another change",
  async () => {
    const other: ChangeWireDto = { ...withCheckout, id: "OTHER-1", title: "Another change" };
    const answers = {
      ...tabAnswers(withCheckout),
      ...changePage(other.id, "Another change"),
      "/api/changes": [withCheckout, other],
      [`/api/changes/${other.id}`]: other,
      [`/api/changes/${other.id}/tabs`]: {
        tabs: [{ id: "review", title: "Files", extension: "review", layout: "full" }],
      },
    };
    const page = await open(`/changes/${CHANGE.id}/review`, {
      answers,
      handle: (request) => {
        const review = `/api/ext/review/changes/${other.id}/`;
        if (request.path === `${review}shelves`) return [];
        if (request.path === `${review}local`) return clean;
        return answer(request);
      },
    });
    await listTab(page, "Files").click();
    await openRepo(page);
    await row(page, "api/src").click();
    await row(page, "api/src/main.ts").click();
    const path = page.locator(".local .viewer-path", { hasText: "src/main.ts" });
    await path.waitFor();

    const shownAgain = async (): Promise<void> => {
      await path.waitFor();
      expect(await listTab(page, "Files").getAttribute("aria-selected")).toBe("true");
      await until(
        async () => await row(page, "api/src/main.ts").getAttribute("aria-selected"),
        "true",
        budget(10_000),
      );
    };
    await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
    await page.locator(".local").waitFor({ state: "detached" });
    await page.locator('.tool-strip .tool-tab[title="Files"]').click();
    await shownAgain();

    await page.locator(".sidebar .change-entry button", { hasText: "Another change" }).first().click();
    await page.locator(".change-bar .change-name", { hasText: "Another change" }).waitFor();
    await page.locator('.tool-strip .tool-tab[title="Files"]').click();
    // The other change's tab is its own: on Git, with nothing shown.
    await until(async () => await listTab(page, "Git").getAttribute("aria-selected"), "true", budget(10_000));
    expect(await page.locator(".local .viewer-path").count()).toBe(0);
    await page.locator(".sidebar .change-entry button", { hasText: CHANGE.title }).first().click();
    await shownAgain();
  },
  60_000,
);

test.skipIf(!usable)(
  "the edge between the list and the viewer is dragged and moved by key, and its width is remembered",
  async () => {
    const page = await openTab();
    const handle = page.locator(".local > .resize-edge");
    const listWidth = async (): Promise<number> =>
      Math.round((await page.locator(".local .files").boundingBox())?.width ?? 0);
    await until(listWidth, 340, budget(5_000));
    const tab = await page.locator(".local").boundingBox();
    const box = await handle.boundingBox();
    if (tab === null || box === null) throw new Error("the Files tab did not lay out");
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(tab.x + 420, y, { steps: 4 });
    await until(listWidth, 420, budget(5_000));
    // Held at the list's minimum, and at the viewer's.
    await page.mouse.move(tab.x + 20, y, { steps: 4 });
    await until(listWidth, 220, budget(5_000));
    await page.mouse.move(tab.x + tab.width, y, { steps: 4 });
    await until(listWidth, Math.round(tab.width - 290), budget(5_000));
    await page.mouse.move(tab.x + 400, y, { steps: 4 });
    await page.mouse.up();
    await until(listWidth, 400, budget(5_000));
    await handle.press("ArrowRight");
    await until(listWidth, 416, budget(5_000));

    await page.reload();
    await page.locator(".local").waitFor({ timeout: budget(15_000) });
    await until(listWidth, 416, budget(5_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "the list is put away and brought back as it was, by mouse and by key, and what it would say is still said",
  async () => {
    let failing = false;
    const page = await openTab(withCheckout, (request) =>
      failing && request.path === `/api/ext/review/changes/${CHANGE.id}/shelves`
        ? Response.json({ error: "the shelves could not be read" }, { status: 500 })
        : answer(request),
    );
    await openRepo(page);
    await row(page, "api/src").click();
    await row(page, "api/src/main.ts").waitFor();
    const list = page.locator(".local .files");
    const viewerWidth = async (): Promise<number> =>
      (await page.locator(".local .diff-pane").boundingBox())?.width ?? 0;
    const beside = await viewerWidth();
    const focusedLabel = (): Promise<string | null> =>
      page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null);

    await page.getByRole("button", { name: "Hide the file list" }).click();
    await list.waitFor({ state: "hidden", timeout: budget(5_000) });
    expect(await viewerWidth()).toBeGreaterThan(beside + 250);
    expect(await page.locator(".local > .resize-edge").count()).toBe(0);
    expect(await focusedLabel()).toBe("Show the file list");

    // The list's error is over the viewer meanwhile.
    failing = true;
    const error = page.locator(".local-messages .error-banner", { hasText: "the shelves could not be read" });
    await error.waitFor({ timeout: budget(15_000) });
    failing = false;

    // Back, with its folders still open.
    await page.getByRole("button", { name: "Show the file list" }).click();
    await row(page, "api/src/main.ts").waitFor({ timeout: budget(5_000) });
    expect(await focusedLabel()).toBe("Hide the file list");

    // By the leader's key, and kept over a reload.
    await page.keyboard.press("Control+Space");
    await page.keyboard.press("l");
    await list.waitFor({ state: "hidden", timeout: budget(5_000) });
    // The hidden browser's key numbers nothing, so the next one still brings the list back.
    await page.keyboard.press("Control+Space");
    await page.keyboard.press("k");
    await page.keyboard.press("l");
    await list.waitFor({ timeout: budget(5_000) });
    await page.getByRole("button", { name: "Hide the file list" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Show the file list" }).waitFor({ timeout: budget(15_000) });
    expect(await list.isVisible()).toBe(false);

    // On a narrow page the rail is a row over the viewer.
    await page.setViewportSize({ width: 600, height: 700 });
    await until(
      async () => {
        const rail = await page.locator(".local > .pane-rail").boundingBox();
        const viewer = await page.locator(".local .diff-pane").boundingBox();
        const tab = await page.locator(".local").boundingBox();
        if (rail === null || viewer === null || tab === null) return false;
        return viewer.y >= rail.y + rail.height && Math.round(viewer.width) === Math.round(tab.width);
      },
      true,
      budget(5_000),
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "the change folder's polling reads no folder of a checkout again",
  async () => {
    const page = await openTab();
    await openRepo(page);
    await row(page, "api/src").waitFor();
    const listed = (root: string): number =>
      requests("/list").filter((request) => request.search.get("root") === root).length;
    // Settled first: the checkout's first status is news of its files.
    const polled = listed("change");
    await until(async () => listed("change") > polled, true, budget(15_000));
    const checkout = listed("checkout");
    const again = listed("change");
    await until(async () => listed("change") > again, true, budget(15_000));
    expect(listed("checkout")).toBe(checkout);
  },
  60_000,
);

test.skipIf(!usable)(
  "a file is copied from the change folder into a checkout, and an open one moved there is followed",
  async () => {
    const page = await openTab();
    await openRepo(page);
    await row(page, "api/src").waitFor();
    await row(page, "PLAN.md").click();
    await page.locator(".local .viewer-path", { hasText: "PLAN.md" }).waitFor();
    // The repository's own folder is not offered to be copied.
    await row(page, "api").click({ button: "right" });
    expect(
      await page.locator('[role="menu"] [role="menuitem"]', { hasText: /^Copy(?! path)/ }).isDisabled(),
    ).toBe(true);
    await page.keyboard.press("Escape");
    const pasteInSrc = async (key: "c" | "x"): Promise<void> => {
      await row(page, "PLAN.md").click();
      await page.keyboard.press(`Control+${key}`);
      await row(page, "api/src").click({ button: "right" });
      await page.locator('[role="menu"] [role="menuitem"]', { hasText: /^Paste/ }).click();
    };
    const sent = {
      root: { _tag: "change", change: CHANGE.id },
      from: "PLAN.md",
      to: "src/PLAN.md",
      toRoot: { _tag: "checkout", change: CHANGE.id, repo: REPO },
    };
    await pasteInSrc("c");
    await until(async () => requests("/copy", "POST").length, 1, budget(10_000));
    expect(requests("/copy", "POST")[0]?.body).toEqual(sent);

    await pasteInSrc("x");
    await until(async () => requests("/move", "POST").length, 1, budget(10_000));
    expect(requests("/move", "POST")[0]?.body).toEqual(sent);
    // The pane shows the file where it is now, read from its new root.
    await page.locator(".local .viewer-path", { hasText: "src/PLAN.md" }).waitFor();
    expect(requests("/read").at(-1)?.search.get("root")).toBe("checkout");
  },
  60_000,
);

test.skipIf(!usable)(
  "in leader mode the browser is one key that numbers its controls, beside the change's own row",
  async () => {
    const page = await openTab();
    await row(page, "PLAN.md").waitFor();
    const caps = (): Promise<readonly string[]> =>
      page.$$eval(".leader-key", (keys) => keys.map((key) => key.textContent ?? ""));
    const lead = async (): Promise<void> => {
      await page.keyboard.press("Control+Space");
      await page.locator(".leader-key", { hasText: /^K$/ }).waitFor();
    };
    /** Press K, then the number of the browser's control with this name. */
    const pick = async (control: Locator): Promise<void> => {
      await lead();
      await page.keyboard.press("k");
      await page.locator(".leader-key.number").first().waitFor();
      const box = await control.boundingBox();
      if (box === null) throw new Error("the control is not shown");
      const label = await page.$$eval(
        ".leader-key.number",
        (keys, at) =>
          keys.find((key) => {
            const { x, y, width, height } = key.getBoundingClientRect();
            const [cx, cy] = [x + width / 2, y + height / 2];
            return cx >= at.x && cx <= at.x + at.width && cy >= at.y && cy <= at.y + at.height;
          })?.textContent ?? "",
        box,
      );
      if (label === "") throw new Error("no number sits on that control");
      await page.keyboard.press(label);
    };

    await lead();
    const shown = await caps();
    expect(shown).toEqual(expect.arrayContaining(["A", "G", "H", "K", "M", "N"]));
    expect(shown.filter((key, index) => shown.indexOf(key) !== index)).toEqual([]);
    // The title row's letters are its own here too.
    await page.keyboard.press("h");
    await page.waitForSelector(".change-bar [data-leader-menu]");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".change-bar [data-leader-menu]", { state: "detached" });
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });

    const filter = browser(page).getByPlaceholder("Filter");
    await pick(filter);
    await page.waitForSelector(".leader-layer", { state: "detached" });
    expect(await filter.evaluate((field) => field === document.activeElement)).toBe(true);

    // A menu picked by its number is numbered in its turn, and a number there runs its item.
    await row(page, "PLAN.md").click();
    await pick(browser(page).getByRole("button", { name: "Actions for PLAN.md", exact: true }));
    await page.waitForSelector(".fb-menu");
    await page.locator(".leader-key.number").first().waitFor();
    const items = await page.$$eval(".fb-menu [role='menuitem']:not(:disabled) .fb-menu-label", (labels) =>
      labels.map((label) => label.textContent),
    );
    await page.keyboard.press(String(items.indexOf("Rename") + 1));
    await page.waitForSelector(".fb-name-field input:focus");
  },
  60_000,
);

test.skipIf(!usable)(
  "a delete of entries in two roots asks once, and deletes each from its own",
  async () => {
    const assessed = (file: string): DeletionAssessment => ({
      file,
      kind: "file",
      files: 1,
      lost: [{ path: file, reason: file === "PLAN.md" ? "not-in-git" : "untracked" }],
      lostCount: 1,
      revision: `${file}-1`,
    });
    const page = await openTab(withCheckout, (request) => {
      if (request.path === "/api/files/deletion") return assessed(request.search.get("file") ?? "");
      if (request.path === "/api/files" && request.method === "DELETE") return {};
      return answer(request);
    });
    await openRepo(page);
    await row(page, "api/logo.png").click();
    await row(page, "PLAN.md").click({ modifiers: ["ControlOrMeta"] });
    await page.keyboard.press("Delete");
    const dialog = page.locator("dialog.delete-path");
    await dialog.locator(".lost-path").first().waitFor();
    expect(await dialog.locator(".lost-path").allInnerTexts()).toEqual(["api/logo.png", "PLAN.md"]);
    await dialog.locator("button.danger").click();
    await until(async () => deletes().length, 2, budget(10_000));
    expect(
      deletes().map((r) => ["root", "repo", "file", "revision"].map((name) => r.search.get(name))),
    ).toEqual([
      ["checkout", REPO, "logo.png", "logo.png-1"],
      ["change", null, "PLAN.md", "PLAN.md-1"],
    ]);
  },
  60_000,
);

test.skipIf(!usable)(
  "the open file renamed in the tree is followed to its new name",
  async () => {
    const page = await openTab();
    await openRepo(page);
    await row(page, "api/src").click();
    await row(page, "api/src/main.ts").click();
    await page.locator(".local .viewer-path", { hasText: "src/main.ts" }).waitFor();
    await row(page, "api/src/main.ts").click({ button: "right" });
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
  "open folders are remembered across a switch of tab",
  async () => {
    const page = await openTab();
    await openRepo(page);
    await row(page, "api/src").click();
    await row(page, "api/src/main.ts").waitFor();
    await listTab(page, "Git").click();
    await browser(page).waitFor({ state: "detached" });
    await listTab(page, "Files").click();
    await until(async () => await row(page, "api/src").getAttribute("aria-expanded"), "true", budget(10_000));

    // Away to another tab and back: the tab is drawn anew, and the folders come back open.
    await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
    await browser(page).waitFor({ state: "detached" });
    await page.locator('.tool-strip .tool-tab[title="Files"]').click();
    await until(async () => await row(page, "api/src").getAttribute("aria-expanded"), "true", budget(10_000));
    await row(page, "api/src/main.ts").waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a repository that leaves the change while the tab is open leaves the tree",
  async () => {
    const page = await openTab();
    await openRepo(page);
    await row(page, "api/src").waitFor();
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
    await row(page, "api").waitFor({ state: "detached" });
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
  "Go to file finds a file across the change by part of its name, and shows it in Files",
  async () => {
    const page = await openTab();
    await listTab(page, "Git").click();
    await page.locator(".local .go-to-file").click();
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
    // From Git, the list is on Files, with the folders opened to it.
    await until(
      async () => await row(page, "api/src/main.ts").getAttribute("aria-selected"),
      "true",
      budget(10_000),
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "New file makes a file in the folder looked at and opens it; Rename in the heading moves it",
  async () => {
    const page = await openTab();
    await openRepo(page);
    await row(page, "api/src").click();
    await row(page, "api/src/main.ts").waitFor();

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
    await openRepo(page);
    await row(page, "api/src").waitFor();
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
      await openRepo(page);
      await row(page, "api/src").click();
      await row(page, "api/src/main.ts").click();
      await page.locator(".local .viewer.text .cm-content").waitFor();

      const dialog = page.locator("dialog.delete-path");
      const ask = async (): Promise<void> => {
        await row(page, "api/src").click({ button: "right" });
        await page.locator('[role="menu"] [role="menuitem"]', { hasText: "Delete" }).click();
        await dialog.locator(".lost-paths li", { hasText: "api/src/node_modules/" }).waitFor();
      };
      await ask();
      expect(await dialog.locator(".lost-path").allInnerTexts()).toEqual([
        "api/src/main.ts",
        "api/src/node_modules/",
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
      await row(page, "api/docs").waitFor();
      expect(await row(page, "api/src/main.ts").count()).toBe(0);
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
    await openRepo(page);
    await row(page, "api/src").click();
    await row(page, "api/src/main.ts").click();
    await page.locator(".local .viewer-path", { hasText: "src/main.ts" }).waitFor();
    expect(await browser(page).locator(".fb-read-only").count()).toBe(1);
    expect(await browser(page).locator('button[aria-label="New file"]').count()).toBe(0);
    expect(await page.locator(".local .viewer-action").count()).toBe(0);
    await row(page, "api/src/main.ts").click({ button: "right" });
    const items = await page.locator('[role="menu"] [role="menuitem"]').allInnerTexts();
    expect(items.some((item) => /Rename|Delete|Move/.test(item))).toBe(false);
  },
  60_000,
);

test.skipIf(!usable)(
  "a checkout that still has .corvi/actions/ says so, and moves it apart on one click",
  async () => {
    const page = await openTab(withCheckout, (request) => {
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
    });
    const line = page.locator(".local .actions-folder");
    // Nothing is said of a checkout that is not open.
    await row(page, "change.json").waitFor();
    expect(await line.count()).toBe(0);

    await openRepo(page);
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
      const page = await openTab(withCheckout, (request) => {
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
      });
      await openRepo(page);
      await row(page, "api/.corvi").click();
      const skill = row(page, "api/.corvi/review");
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
      // Its name is not its folder's, which is a problem.
      const skillText = "---\nname: another\ndescription: Reviews.\n---\n";
      const page = await openTab(withCheckout, (request) => {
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
      });
      await openRepo(page);
      await row(page, "api/.corvi").click();
      const skill = row(page, "api/.corvi/review");
      await skill.waitFor({ timeout: budget(10_000) });
      await until(async () => skill.locator("svg title").count(), 1, budget(10_000));
      await skill.click();
      await until(
        async () => requests("/read").some((one) => one.search.get("file") === ".corvi/review/SKILL.md"),
        true,
        budget(10_000),
      );
      // What is wrong with it is said, without the path the heading has.
      const hint = page.locator(".viewer-config-editor > .hint");
      await hint.waitFor({ timeout: budget(10_000) });
      expect(await hint.innerText()).toBe('SKILL.md: name "another" is not the folder\'s name "review"');

      // Inside a skill: neither a new file of the configuration nor an import.
      await skill.click({ button: "right" });
      const items = (): Promise<string[]> =>
        page.locator('[role="menu"] [role="menuitem"]').allTextContents();
      await page.locator('[role="menu"]').waitFor();
      expect((await items()).some((item) => /Import skill|New skill/.test(item))).toBe(false);
      await page.keyboard.press("Escape");

      await row(page, "api/.corvi").click({ button: "right" });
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
      const page = await openTab(withCheckout, (request) => {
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
      });
      await openRepo(page);
      await row(page, "api/docs").click();
      await row(page, "api/docs/principles").click();
      await row(page, "api/docs/principles/files.decision.md").click();
      // The tree, with the decision under its principle, beside its card.
      const tree = page.locator(".principles-tree");
      await tree.locator(".principles-row.open", { hasText: "files" }).waitFor({ timeout: budget(10_000) });
      // Until the other files are read, the open one stands alone.
      await tree.locator(".principles-name", { hasText: "simplicity" }).waitFor({ timeout: budget(10_000) });
      expect(await tree.locator(".principles-row .principles-name").allInnerTexts()).toEqual([
        "simplicity",
        "files",
      ]);
      // The heading has the path, and the editor does not repeat it.
      expect(await page.locator(".viewer-path").innerText()).toBe("docs/principles/files.decision.md");
      expect(await page.locator(".viewer-config-editor > .hint").count()).toBe(0);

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
