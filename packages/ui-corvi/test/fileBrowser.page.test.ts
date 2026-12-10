import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { ChangeWireDto } from "@corvi/contracts/api";
import type {
  DeletionAssessment,
  FileContent,
  LocalStatus,
  TreeListing,
} from "@corvi/contracts/integrations/review";
import { budget, until } from "@corvi/test-support/wait";
import { change, changePage } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, type FakeRequest } from "./page/server.ts";

/**
 * The Changes tab's file browser in a real browser: the change folder and a checkout as trees,
 * a text file in the editor that saves against the revision it read, the change's record held
 * read-only, and an image shown as one. The routes behind it — confinement, git's view of the
 * checkout, the revision check — are the server's (`apps/server/test/reviewFiles.test.ts`).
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

const status: LocalStatus = { repo: REPO, name: "api", files: [], unpushed: 0, tracked: true };

/** An answer the fake holds back until the test lets it go, to see what is shown meanwhile. */
const heldAnswer = (body: unknown): { readonly response: Response; readonly release: () => void } => {
  let release = (): void => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      release = () => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
        controller.close();
      };
    },
  });
  return { response: new Response(stream, { headers: { "content-type": "application/json" } }), release };
};

/** The tree listing held back, by its folder. */
let held: { readonly dir: string; readonly response: Response; readonly release: () => void } | null = null;
const hold = (dir: string, listing: TreeListing): void => {
  held = { dir, ...heldAnswer(listing) };
};

/** The answer to a create or a rename, when a test holds it back. */
let heldChange: ReturnType<typeof heldAnswer> | null = null;

/** What the server says a delete would lose, and what it finds once the page deletes on that: with a
 * `changed`, the delete is a conflict and that is the answer from then on. */
let deletion: { readonly now: DeletionAssessment; readonly changed?: DeletionAssessment } | null = null;

/** The checkout's root as a test has it now, in place of the one in `trees`. */
let checkoutRoot: TreeListing | null = null;
const rootOf = (...folders: readonly string[]): TreeListing => ({
  entries: folders.map((name) => ({ name, path: name, kind: "directory" })),
});

/** The review extension's routes, as the fake server answers them. */
const review = (request: FakeRequest): unknown => {
  const prefix = `/api/ext/review/changes/${CHANGE.id}/`;
  if (!request.path.startsWith(prefix)) return undefined;
  const route = request.path.slice(prefix.length);
  const root = request.search.get("path") ?? "change";
  if (route === "shelves") return [];
  if (route === "local") return status;
  if (route === "tree" && held !== null && request.search.get("dir") === held.dir) return held.response;
  if (route === "tree" && root === REPO && request.search.get("dir") === "" && checkoutRoot !== null)
    return checkoutRoot;
  if (route === "tree") return trees[`${root}:${request.search.get("dir") ?? ""}`] ?? { entries: [] };
  if (route === "file" && request.method === "GET") {
    // A file the test made or renamed is there, empty.
    return (
      files[`${root}:${request.search.get("file")}`] ?? {
        _tag: "Text",
        text: "",
        revision: "new-1",
        bytes: 0,
      }
    );
  }
  if (route === "file/deletion") return deletion?.now;
  if (route === "file" && request.method === "DELETE" && deletion !== null) {
    if (deletion.changed) deletion = { now: deletion.changed };
    return request.search.get("revision") === deletion.now.revision
      ? {}
      : Response.json({ error: "src changed since you were asked: nothing was deleted" }, { status: 409 });
  }
  if (route === "file" && request.method === "PUT") return { revision: "saved-1" };
  if (request.method === "POST" && route.startsWith("file") && heldChange !== null)
    return heldChange.response;
  if (route === "file" && request.method === "POST") {
    const file = (request.body as { file: string }).file;
    // What is there already is a conflict, in the server's words.
    if (file === "src/main.ts")
      return Response.json({ error: "src/main.ts is there already" }, { status: 409 });
    // Where git ignores it, the server says so.
    return file.startsWith("build/") ? { file, ignored: true } : { file };
  }
  if (route === "file/rename") return { file: (request.body as { to: string }).to };
  if (route === "files") {
    return root === "change"
      ? { files: ["PLAN.md", "change.json"], truncated: false }
      : { files: ["logo.png", "src/main.ts"], truncated: false };
  }
  return undefined;
};

const openTab = (shown: ChangeWireDto = withCheckout): Promise<Page> =>
  open(`/changes/${CHANGE.id}/review`, {
    answers: {
      "/api/changes": [shown],
      [`/api/changes/${CHANGE.id}`]: shown,
      ...changePage(CHANGE.id, CHANGE.title),
      [`/api/changes/${CHANGE.id}/tabs`]: { tabs: [{ id: "review", title: "Changes", extension: "review" }] },
    },
    handle: review,
  });

test.skipIf(!usable)(
  "the change folder and a checkout open as trees, and a file opens as what it is",
  async () => {
    const page = await openTab();
    const folder = page.locator(".local .change-folder");
    await folder.locator(".tree-toggle").click();
    await folder.locator(".tree-row", { hasText: "change.json" }).waitFor();
    expect((await folder.locator(".tree-row").allInnerTexts()).map((s) => s.trim())).toEqual([
      "PLAN.md",
      "change.json",
    ]);

    // The record opens read-only.
    await folder.locator(".tree-row", { hasText: "change.json" }).click();
    await page.locator(".local .viewer.text .cm-content").waitFor();
    expect((await page.locator(".local .viewer-heading-row .summary").innerText()).trim()).toBe("read-only");
    expect(await page.locator(".local .viewer.text .cm-content").getAttribute("contenteditable")).toBe(
      "false",
    );

    // A source file opens in the editor, and an edit is saved against the revision it read.
    const checkout = page.locator(".local .group:not(.change-folder)");
    await checkout.locator(".tree-toggle").click();
    await checkout.locator(".tree-row.folder", { hasText: "src" }).click();
    await checkout.locator(".tree-row", { hasText: "main.ts" }).click();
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
    const saves = (): FakeRequest[] =>
      fake().requests.filter((r) => r.method === "PUT" && r.path.endsWith("/file"));
    await until(async () => saves().length > 0, true, budget(10_000));
    expect(saves()[0]!.body).toEqual({
      path: REPO,
      file: "src/main.ts",
      text: "export const a = 1;\n// more",
      baseRevision: "main-1",
    });

    // An image is shown, with its size.
    await checkout.locator(".tree-row", { hasText: "logo.png" }).click();
    await page.locator(".local .image-view figcaption").waitFor();
    expect((await page.locator(".local .image-view figcaption").innerText()).trim()).toBe("1 × 1");
  },
  60_000,
);

test.skipIf(!usable)(
  "an opened folder says it is loading until its listing comes",
  async () => {
    hold("src", trees[`${REPO}:src`]!);
    try {
      const page = await openTab();
      const checkout = page.locator(".local .group:not(.change-folder)");
      await checkout.locator(".tree-toggle").click();
      await checkout.locator(".tree-row.folder", { hasText: "src" }).click();
      await checkout.locator(".tree .hint", { hasText: "loading…" }).waitFor();
      held!.release();
      await checkout.locator(".tree-row", { hasText: "main.ts" }).waitFor();
      expect(await checkout.locator(".tree .hint", { hasText: "loading…" }).count()).toBe(0);
    } finally {
      held = null;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a folder opened while a new one is being made stays open, and the new one is listed",
  async () => {
    const answer = (heldChange = heldAnswer({ file: "assets" }));
    try {
      const page = await openTab();
      const checkout = page.locator(".local .group:not(.change-folder)");
      await checkout.locator(".tree-toggle").click();
      const src = checkout.locator(".tree-row.folder", { hasText: "src" });
      await src.waitFor();
      await checkout.locator(".tree-new", { hasText: "New folder…" }).click();
      const field = checkout.locator('.name-field input[aria-label="New folder\'s path"]');
      await field.pressSequentially("assets");
      await field.press("Enter");
      await src.click();
      await checkout.locator(".tree-row", { hasText: "main.ts" }).waitFor();
      checkoutRoot = rootOf("assets", "src");
      answer.release();
      await checkout.locator(".tree-row.folder", { hasText: "assets" }).waitFor();
      expect(await src.getAttribute("aria-expanded")).toBe("true");
      expect(await checkout.locator(".tree-row", { hasText: "main.ts" }).count()).toBe(1);
    } finally {
      heldChange = null;
      checkoutRoot = null;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a folder opened while another is being renamed stays open, and the renamed one is listed",
  async () => {
    const answer = (heldChange = heldAnswer({ file: "lib" }));
    checkoutRoot = rootOf("docs", "src");
    try {
      const page = await openTab();
      const checkout = page.locator(".local .group:not(.change-folder)");
      await checkout.locator(".tree-toggle").click();
      const docs = checkout.locator(".tree-row.folder", { hasText: "docs" });
      await docs.waitFor();
      await checkout.locator(".tree-line", { hasText: "src" }).hover();
      await checkout.locator('.tree-action[aria-label="Rename src"]').click();
      const field = checkout.locator('.name-field input[aria-label="New path for src"]');
      await field.fill("lib");
      await field.press("Enter");
      await docs.click();
      await until(async () => await docs.getAttribute("aria-expanded"), "true", budget(10_000));
      checkoutRoot = rootOf("docs", "lib");
      answer.release();
      await checkout.locator(".tree-row.folder", { hasText: "lib" }).waitFor();
      expect(await docs.getAttribute("aria-expanded")).toBe("true");
      expect(await checkout.locator(".tree-row.folder", { hasText: "src" }).count()).toBe(0);
    } finally {
      heldChange = null;
      checkoutRoot = null;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "Go to file finds a file across the change by part of its name and opens it in its tree",
  async () => {
    const page = await openTab();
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
    // Its tree opened to it, the folder included.
    const checkout = page.locator(".local .group:not(.change-folder)");
    await checkout.locator(".tree-row.selected", { hasText: "main.ts" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "New file makes a file in the folder being looked at, and Rename moves the one shown",
  async () => {
    const page = await openTab();
    const checkout = page.locator(".local .group:not(.change-folder)");
    await checkout.locator(".tree-toggle").click();
    await checkout.locator(".tree-row.folder", { hasText: "src" }).click();
    await checkout.locator(".tree-row", { hasText: "main.ts" }).click();
    await page.locator(".local .viewer.text .cm-content").waitFor();

    await checkout.locator(".tree-new", { hasText: "New file…" }).click();
    const field = checkout.locator('.name-field input[aria-label="New file\'s path"]');
    expect(await field.inputValue()).toBe("src/");
    // A path that is taken is said under the field, which stays open to try again.
    await field.pressSequentially("main.ts");
    await field.press("Enter");
    await checkout.locator(".name-field .hint.error", { hasText: "there already" }).waitFor();
    expect(await page.locator(".local .files > .error-banner").count()).toBe(0);
    await field.fill("src/");
    await field.pressSequentially("util.ts");
    await field.press("Enter");
    const posts = (): FakeRequest[] =>
      fake().requests.filter((r) => r.method === "POST" && r.path.endsWith("/file"));
    await until(async () => posts().length > 0, true, budget(10_000));
    expect(posts().at(-1)!.body).toEqual({ path: REPO, file: "src/util.ts" });
    await until(
      async () => (await page.locator(".local .viewer-path").innerText()).trim(),
      "src/util.ts",
      budget(10_000),
    );

    await page.locator(".local .viewer-rename-button").click();
    const rename = page.locator('.local .viewer-heading .name-field input[aria-label="New path"]');
    // The name is selected, without its extension: typing replaces just that.
    await page.keyboard.type("helpers");
    expect(await rename.inputValue()).toBe("src/helpers.ts");
    await rename.press("Enter");
    const renames = (): FakeRequest[] => fake().requests.filter((r) => r.path.endsWith("/file/rename"));
    await until(async () => renames().length > 0, true, budget(10_000));
    expect(renames()[0]!.body).toEqual({ path: REPO, from: "src/util.ts", to: "src/helpers.ts" });
    await until(
      async () => (await page.locator(".local .viewer-path").innerText()).trim(),
      "src/helpers.ts",
      budget(10_000),
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a folder is made and renamed from the tree, and a checkout's rename can be git mv",
  async () => {
    const page = await openTab();
    const checkout = page.locator(".local .group:not(.change-folder)");
    await checkout.locator(".tree-toggle").click();
    await checkout.locator(".tree-row.folder", { hasText: "src" }).waitFor();

    // New folder: in a checkout the field for a file in it follows, since git lists no empty folder.
    await checkout.locator(".tree-new", { hasText: "New folder…" }).click();
    await checkout.locator('.name-field input[aria-label="New folder\'s path"]').pressSequentially("assets");
    await checkout.locator('.name-field input[aria-label="New folder\'s path"]').press("Enter");
    const next = checkout.locator('.name-field input[aria-label="New file\'s path"]');
    await next.waitFor();
    expect(await next.inputValue()).toBe("assets/");
    const creates = (): FakeRequest[] =>
      fake().requests.filter((r) => r.method === "POST" && r.path.endsWith("/file"));
    expect(creates().at(-1)!.body).toEqual({ path: REPO, file: "assets", kind: "folder" });
    await next.press("Escape");

    // A folder's Rename…, as git mv.
    await checkout.locator(".tree-line", { hasText: "src" }).hover();
    await checkout.locator('.tree-action[aria-label="Rename src"]').click();
    const field = checkout.locator('.name-field input[aria-label="New path for src"]');
    expect(await field.inputValue()).toBe("src");
    await field.fill("lib");
    await checkout.locator(".name-field-git input").check();
    await field.press("Enter");
    const renames = (): FakeRequest[] => fake().requests.filter((r) => r.path.endsWith("/file/rename"));
    await until(async () => renames().length > 0, true, budget(10_000));
    expect(renames()[0]!.body).toEqual({ path: REPO, from: "src", to: "lib", git: true });
    await until(async () => await field.count(), 0, budget(10_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "a new file where git ignores it is made, and the pane says the tree will not list it",
  async () => {
    const page = await openTab();
    const checkout = page.locator(".local .group:not(.change-folder)");
    await checkout.locator(".tree-new", { hasText: "New file…" }).click();
    const field = checkout.locator('.name-field input[aria-label="New file\'s path"]');
    await field.pressSequentially("build/out.js");
    await field.press("Enter");
    await page.locator(".local .notice", { hasText: "git ignores it there" }).waitFor();
    expect((await page.locator(".local .notice").innerText()).trim()).toBe(
      "build/out.js: git ignores it there, so the tree does not list it",
    );
    expect(await field.count()).toBe(0);
  },
  60_000,
);

const deletes = (): FakeRequest[] => fake().requests.filter((r) => r.method === "DELETE");

test.skipIf(!usable)(
  "a folder's Delete names what is lost, asks again when that changed, and leaves the file shown from it",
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
      const checkout = page.locator(".local .group:not(.change-folder)");
      await checkout.locator(".tree-toggle").click();
      await checkout.locator(".tree-row.folder", { hasText: "src" }).click();
      await checkout.locator(".tree-row", { hasText: "main.ts" }).click();
      await page.locator(".local .viewer.text .cm-content").waitFor();

      const dialog = page.locator("dialog.delete-path");
      const ask = async (): Promise<void> => {
        await checkout.locator(".tree-line", { hasText: "src" }).hover();
        await checkout.locator('.tree-action[aria-label="Delete src"]').click();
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

      await ask();
      const yes = dialog.locator("button.danger", { hasText: "Delete for good" });
      await yes.click();
      await dialog.locator(".error-banner", { hasText: "nothing was deleted" }).waitFor();
      await dialog.locator(".lost-path", { hasText: "src/new.ts" }).waitFor();
      expect(await page.locator(".local .viewer-path").count()).toBe(1);

      checkoutRoot = rootOf("docs");
      await yes.click();
      await until(async () => await dialog.count(), 0, budget(10_000));
      expect(
        deletes().map((r) => [r.search.get("path"), r.search.get("file"), r.search.get("revision")]),
      ).toEqual([
        [REPO, "src", "first"],
        [REPO, "src", "second"],
      ]);
      await page.locator(".local .notice", { hasText: "src is deleted" }).waitFor();
      await checkout.locator(".tree-row.folder", { hasText: "docs" }).waitFor();
      expect(await checkout.locator(".tree-row", { hasText: "main.ts" }).count()).toBe(0);
      expect(await page.locator(".local .viewer-path").count()).toBe(0);
    } finally {
      deletion = null;
      checkoutRoot = null;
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
      const folder = page.locator(".local .change-folder");
      await folder.locator(".tree-toggle").click();
      await folder.locator(".tree-row", { hasText: "change.json" }).click();
      await page.locator(".local .viewer-path", { hasText: "change.json" }).waitFor();
      expect(await page.locator(".local .viewer-delete-button").count()).toBe(0);

      await folder.locator(".tree-row", { hasText: "PLAN.md" }).click();
      await page.locator(".local .viewer-delete-button").click();
      const dialog = page.locator("dialog.delete-path");
      await dialog.locator("p", { hasText: "this cannot be undone" }).waitFor();
      await dialog.locator("button.danger", { hasText: "Delete for good" }).click();
      await until(async () => await page.locator(".local .viewer-path").count(), 0, budget(10_000));
      expect(await dialog.count()).toBe(0);
      // The change folder is the root that no repository names.
      expect(deletes().map((r) => [r.search.get("path"), r.search.get("file")])).toEqual([[null, "PLAN.md"]]);
    } finally {
      deletion = null;
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a finished change's files and folders are shown without Rename or Delete",
  async () => {
    const page = await openTab({
      ...withCheckout,
      state: "Completed",
      completedAt: "2026-12-02T09:00:00.000Z",
    });
    const checkout = page.locator(".local .group:not(.change-folder)");
    await checkout.locator(".tree-toggle").click();
    await checkout.locator(".tree-row.folder", { hasText: "src" }).click();
    await checkout.locator(".tree-row", { hasText: "main.ts" }).click();
    await page.locator(".local .viewer-path", { hasText: "src/main.ts" }).waitFor();
    expect(await page.locator(".local .tree-action").count()).toBe(0);
    expect(await page.locator(".local .viewer-action").count()).toBe(0);
  },
  60_000,
);
