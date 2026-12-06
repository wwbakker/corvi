import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { ChangeWireDto } from "@corvi/contracts/api";
import type { FileContent, LocalStatus, TreeListing } from "@corvi/contracts/integrations/review";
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

/** The review extension's routes, as the fake server answers them. */
const review = (request: FakeRequest): unknown => {
  const prefix = `/api/ext/review/changes/${CHANGE.id}/`;
  if (!request.path.startsWith(prefix)) return undefined;
  const route = request.path.slice(prefix.length);
  const root = request.search.get("path") ?? "change";
  if (route === "shelves") return [];
  if (route === "local") return status;
  if (route === "tree") return trees[`${root}:${request.search.get("dir") ?? ""}`] ?? { entries: [] };
  if (route === "file" && request.method === "GET") return files[`${root}:${request.search.get("file")}`];
  if (route === "file" && request.method === "PUT") return { revision: "saved-1" };
  return undefined;
};

const openTab = (): Promise<Page> =>
  open(`/changes/${CHANGE.id}/review`, {
    answers: {
      "/api/changes": [withCheckout],
      [`/api/changes/${CHANGE.id}`]: withCheckout,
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
    expect(await until(async () => saves().length > 0, true, budget(10_000))).toBe(true);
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
  budget(60_000),
);
