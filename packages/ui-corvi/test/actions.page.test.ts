import { expect, test } from "bun:test";
import { Result } from "effect";
import type { Page } from "playwright";
import { parseActionFile } from "@corvi/actions/model";
import { builtinActionsDir } from "@corvi/actions/node";
import { VIEWPORT } from "@corvi/test-support/browser";
import { editorText, fillEditor } from "./page/editor.ts";
import { fakeChanges } from "./page/changes.ts";
import { fakeFileStore, shippedFiles, type FakeFileStore, type ParsedFile } from "./page/files.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * The Actions page's editor, through the page: an action file is edited in the frame the plan's
 * editor takes — the Markdown source in the shared editor, not a textarea — with the fields'
 * documentation docked to its right. The panel opens and closes and stays where it was left,
 * the field the caret is in is lit, and Save writes the file at once. The field vocabulary
 * itself is pinned in packages/actions/test/fields.test.ts, and the server's file store and its
 * refusals in apps/server/test/actions.test.ts; this is the product surface.
 *
 * The fake keeps the files (`page/files.ts`), parsed by the actions' own parser, so a write the
 * server would refuse is refused here with the same reasons. What is typed and not saved is
 * guarded on the way out, the same three answers the settings page asks for
 * (docs/decisions/unsaved-changes.md).
 */
const { usable, open } = await usePageHarness("actions");

/** The action being edited: enough fields that the caret has somewhere to go. Its id is not a
 * built-in's, or the list would hold two rows naming the same file. */
const source = [
  "---",
  "label: Review",
  "kind: prompt",
  "target: active",
  "phases:",
  "  - Verification",
  "---",
  "Look it over, then send it.",
  "",
].join("\n");

/** What the file reads after the save test's typing: plain lines only — pressing Enter in a
 * list would (correctly) continue the list, which is the editor's business, not the save's. */
const typed = ["---", "label: Review it", "kind: prompt", "target: active", "---", "Look it over.", ""].join(
  "\n",
);

/** An action file as the server lists it: its label and switch, or why it is not an action. */
const parse = (text: string): ParsedFile => {
  const parsed = parseActionFile(text);
  return Result.isSuccess(parsed)
    ? { label: parsed.success.label, ...(parsed.success.enabled === false ? { enabled: false } : {}) }
    : { problems: parsed.failure.reasons };
};

const REPO_CHANGE = "PROJ-repo-page";
const REPO = "repo";

/** A fresh install's actions — the shipped ones and their global copies — and `look-over.md`;
 * a change whose one checkout carries a good action and a broken one. */
const actionFiles = (): FakeFileStore => {
  const shipped = shippedFiles(builtinActionsDir());
  return fakeFileStore(
    "/api/actions/files",
    "actions",
    [
      ...shipped,
      ...shipped.map((file) => ({ ...file, scope: "global" as const })),
      { scope: "global", id: "look-over", text: source },
      {
        scope: "repository",
        change: REPO_CHANGE,
        repository: REPO,
        id: "broken",
        text: "---\nkind: command\n---\nrm -rf\n",
      },
      { scope: "repository", change: REPO_CHANGE, repository: REPO, id: "repo-look-over", text: source },
    ],
    { parse, repositories: { route: "action-files", checkouts: { [REPO_CHANGE]: [REPO] } } },
  );
};

/** The Actions page over a fresh store, and the store. */
const openActions = async (): Promise<{ page: Page; actions: FakeFileStore }> => {
  const actions = actionFiles();
  const changes = fakeChanges([{ id: REPO_CHANGE, title: "Repo page", state: "Implementation" }]);
  const page = await open("/actions", {
    handle: (request) => actions.handle(request) ?? changes.handle(request),
  });
  await page.waitForSelector(".actions-page");
  return { page, actions };
};

/** On the list, the file's row is where an edit starts. */
const editReview = async (page: Page): Promise<void> => {
  await page.locator(".widget p", { hasText: "look-over.md" }).getByRole("button", { name: "Edit" }).click();
  await page.waitForSelector(".actions-page.editing");
  // CodeMirror draws the placeholder while the document is still empty.
  await page.waitForSelector(".md-editor .cm-placeholder", { state: "detached" });
};

/** Back to the list from wherever the page is, as a reload does. */
const reopenList = async (page: Page): Promise<void> => {
  await page.goto(new URL("/actions", page.url()).href, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".actions-page");
};

/** The documentation says which field the caret is in, once the page has caught up. */
const litIs = async (page: Page, name: string): Promise<void> => {
  await page.waitForFunction(
    (expected) => document.querySelector(".action-docs .field.at h4 code")?.textContent === expected,
    name,
  );
};

/** The text the file holds right now. */
const onDisk = (actions: FakeFileStore): string | undefined => actions.file("global", "look-over")?.text;

test.skipIf(!usable)(
  "an action is edited in the editor's frame, its fields documented beside it",
  async () => {
    const { page } = await openActions();
    await editReview(page);

    // The source is the file, every character of it — the editor, not a textarea.
    expect(await editorText(page.locator(".md-editor"))).toBe(source);
    expect(await page.locator(".actions-page textarea").count()).toBe(0);

    // The frame: the editor fills what the header and the path line leave, the documentation
    // docks to its right at its fixed width, and both end where the page's padding begins —
    // 24px at the window's right edge and 48px above its bottom.
    const editor = await page.locator(".action-editor .md-editor").boundingBox();
    const docs = await page.locator(".action-docs").boundingBox();
    if (!editor || !docs) throw new Error("the editor and its documentation did not lay out");
    expect(Math.abs(editor.y - docs.y)).toBeLessThan(2);
    expect(Math.abs(editor.height - docs.height)).toBeLessThan(2);
    expect(Math.abs(docs.x + docs.width - (VIEWPORT.width - 24))).toBeLessThan(5);
    expect(Math.abs(editor.y + editor.height - (VIEWPORT.height - 48))).toBeLessThan(8);
    expect(Math.abs(docs.width - 320)).toBeLessThan(5);

    // Every field the vocabulary has is documented, named as the file names it.
    const names = await page.locator(".action-docs .field h4 code").allTextContents();
    expect(names).toEqual([
      "label",
      "kind",
      "target",
      "start",
      "submit",
      "phases",
      "notify",
      "keepOpen",
      "onCreate",
      "enabled",
      "body",
    ]);
    // The possible values are the vocabulary's own.
    expect(
      await page
        .locator(".action-docs .field", { hasText: "kind" })
        .locator(".values code")
        .allTextContents(),
    ).toEqual(["prompt", "command"]);
    // And the file's path is on the page.
    expect((await page.locator(".hint code").first().textContent()) ?? "").toContain("look-over.md");

    // The controls are named and where they were: one write on Save, back to the list on Cancel.
    for (const control of ["Hide docs", "Cancel", "Save", "Delete"]) {
      await page.getByRole("button", { name: control }).waitFor();
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "the documentation opens and closes, and stays where it was left",
  async () => {
    const { page } = await openActions();
    await editReview(page);
    await page.waitForSelector(".action-docs");

    await page.getByRole("button", { name: "Hide docs" }).click();
    await page.waitForSelector(".action-docs", { state: "detached" });

    // Left closed, it stays closed: the state is a preference (a cookie), not the page's mood —
    // and editing is the page's own state, so the reload comes back to the list and its Edit.
    await reopenList(page);
    await editReview(page);
    await page.waitForSelector(".action-docs", { state: "detached" });
    await page.getByRole("button", { name: "Show docs" }).click();
    await page.waitForSelector(".action-docs");
  },
  60_000,
);

test.skipIf(!usable)(
  "the field the caret is in is lit",
  async () => {
    const { page } = await openActions();
    await editReview(page);

    // On a field's own line, that field.
    await page.locator(".cm-line", { hasText: "kind: prompt" }).click();
    await litIs(page, "kind");
    // On a phase in its list, the field the list belongs to.
    await page.locator(".cm-line", { hasText: "- Verification" }).click();
    await litIs(page, "phases");
    // Below the frontmatter, the body.
    await page.locator(".cm-line", { hasText: "Look it over" }).click();
    await litIs(page, "body");
  },
  60_000,
);

test.skipIf(!usable)(
  "a write that is not an action is refused, and says why",
  async () => {
    const { page, actions } = await openActions();
    await editReview(page);
    await fillEditor(page.locator(".md-editor"), "no frontmatter at all");
    await page.getByRole("button", { name: "Save" }).click();

    // Still in the editor — a refused write is nothing but the notice and the text to fix.
    await page.locator(".actions-page header .summary", { hasText: "frontmatter" }).waitFor();
    expect(await page.locator(".actions-page.editing").count()).toBe(1);
    expect(onDisk(actions)).toBe(source);
  },
  60_000,
);

/** What the save-guard tests type in: a valid document that is not the file's. Plain lines
 * only (Enter continues a list — the editor's business, not the guard's). */
const guarded = [
  "---",
  "label: Guarded",
  "kind: prompt",
  "target: active",
  "---",
  "Hold these edits.",
  "",
].join("\n");

test.skipIf(!usable)(
  "leaving the editor with unsaved edits asks first",
  async () => {
    // The draft is the editor's until Save, so leaving would take it with it — unless the
    // question is answered first, the same three answers the settings page asks for. The prompt
    // names what is at stake (the file being edited); Stay keeps the edit, Discard leaves it
    // behind, Save and leave writes it on the way out.
    const { page, actions } = await openActions();
    const prompt = page.locator("dialog", { hasText: "Unsaved changes to look-over.md" });
    await editReview(page);
    await fillEditor(page.locator(".md-editor"), guarded);

    // Stay: asked, and nothing else happens.
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await prompt.waitFor();
    expect(new URL(page.url()).pathname).toBe("/actions");
    await page.getByRole("button", { name: "Stay", exact: true }).click();
    await prompt.waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe("/actions");
    expect(await editorText(page.locator(".md-editor"))).toBe(guarded);

    // Discard and leave: the overview shows, and the file never saw the edit.
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await prompt.waitFor();
    await page.getByRole("button", { name: "Discard and leave", exact: true }).click();
    await page.waitForFunction(() => location.pathname === "/");
    expect(onDisk(actions)).toBe(source);

    // Save and leave: the same question, and the edit is written on the way out.
    await reopenList(page);
    await editReview(page);
    await fillEditor(page.locator(".md-editor"), guarded);
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await prompt.waitFor();
    await page.getByRole("button", { name: "Save and leave", exact: true }).click();
    await page.waitForFunction(() => location.pathname === "/");
    expect(onDisk(actions)).toBe(guarded);
  },
  60_000,
);

test.skipIf(!usable)(
  "an editor with nothing unsaved leaves without a question",
  async () => {
    const { page } = await openActions();
    await editReview(page);
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await page.waitForFunction(() => location.pathname === "/");
    expect(await page.locator("dialog").count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a save the server refuses keeps you there with the draft",
  async () => {
    // Save and leave runs the page's own save, so its failure is the page's own: the dialog
    // closes, the notice explains, and the draft is still there to fix or to leave.
    const { page, actions } = await openActions();
    await editReview(page);
    await fillEditor(page.locator(".md-editor"), "no frontmatter at all");
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    const prompt = page.locator("dialog", { hasText: "Unsaved changes to look-over.md" });
    await prompt.waitFor();
    await page.getByRole("button", { name: "Save and leave", exact: true }).click();
    await prompt.waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe("/actions");
    expect(await editorText(page.locator(".md-editor"))).toBe("no frontmatter at all");
    expect((await page.locator(".actions-page header .summary").textContent()) ?? "").toContain(
      "frontmatter",
    );
    expect(onDisk(actions)).toBe(source);
  },
  60_000,
);

test.skipIf(!usable)(
  "Save writes the file at once and returns to the list",
  async () => {
    const { page, actions } = await openActions();
    await editReview(page);
    await fillEditor(page.locator(".md-editor"), typed);
    await page.getByRole("button", { name: "Save" }).click();

    // Back on the list — the row that edit started from is there again.
    await page.waitForSelector(".actions-page:not(.editing)");
    await page.locator(".widget p", { hasText: "look-over.md" }).waitFor();
    expect(onDisk(actions)).toBe(typed);
  },
  60_000,
);

test.skipIf(!usable)(
  "New offers the built-ins as templates, and a copy lands in the scope",
  async () => {
    const { page, actions } = await openActions();
    // The shipped actions are the user's global copies, and templates in the create flow; their
    // own rows only show on asking.
    expect(await page.locator(".widget h3", { hasText: "Built-in" }).count()).toBe(0);

    // Blank: the id typed, the smallest file that parses.
    await page.locator(".widget", { hasText: "Global" }).getByRole("button", { name: "New" }).click();
    await page.waitForSelector("dialog.template-picker");
    await page.getByLabel("new action id").fill("blank-action");
    await page.getByRole("button", { name: "Create" }).click();
    await page.waitForSelector(".actions-page.editing");
    await page.getByRole("button", { name: "Cancel" }).click();

    // The built-in as a template — in the workspace, since Global already holds its copy: its
    // label and one-line description in the row, its text in the preview, and the id
    // defaulting to the template's own.
    await page
      .locator(".widget", { hasText: "Default workspace" })
      .getByRole("button", { name: "New" })
      .click();
    await page.waitForSelector("dialog.template-picker");
    const choice = page.locator(".template-choice", { hasText: "Send PLAN.md instructions" });
    expect((await choice.textContent()) ?? "").toContain("You are helping me refine an idea");
    await choice.click();
    expect((await page.locator(".template-preview").textContent()) ?? "").toContain(
      "You are helping me refine an idea",
    );
    await page.getByRole("button", { name: "Create" }).click();
    await page.waitForSelector(".actions-page.editing");

    // The copy lands in the workspace with the template's id, beside the global copy; the
    // shipped one stays listed apart from both.
    expect(actions.file("workspace", "brief")).toBeDefined();
    expect(actions.file("global", "brief")).toBeDefined();
    expect(actions.file("builtin", "brief")).toBeDefined();
    expect(actions.file("global", "blank-action")).toBeDefined();
  },
  60_000,
);

test.skipIf(!usable)(
  "the Repositories block lists a change's checkout files, and creates, edits and deletes one",
  async () => {
    // A change with one checkout holding a good action and a broken one: the block shows what the
    // change's checkouts carry — problems and all, never hidden.
    const { page, actions } = await openActions();
    await page.locator('select[aria-label="change"]').selectOption({ label: "Repo page" });
    await page.waitForSelector(`h4:text-is("${REPO}")`);

    // The good row and the broken one with its reasons, both in the repository's block.
    expect(await page.locator(".widget p", { hasText: "repo-look-over.md" }).count()).toBe(1);
    expect((await page.locator(".widget p", { hasText: "broken.md" }).textContent()) ?? "").toContain(
      "label",
    );

    // Editing the checkout's file is the same editor's frame; Save writes the checkout file.
    await page
      .locator(".widget p", { hasText: "repo-look-over.md" })
      .getByRole("button", { name: "Edit" })
      .click();
    await page.waitForSelector(".actions-page.editing");
    await fillEditor(page.locator(".md-editor"), typed);
    await page.getByRole("button", { name: "Save" }).click();
    await page.waitForSelector(".actions-page:not(.editing)");
    expect(
      actions.file("repository", "repo-look-over", { change: REPO_CHANGE, repository: REPO })?.text,
    ).toBe(typed);

    // Delete asks, and takes the checkout's file away with it.
    page.on("dialog", (dialog) => void dialog.accept());
    await page
      .locator(".widget p", { hasText: "repo-look-over.md" })
      .getByRole("button", { name: "Delete" })
      .click();
    await page.waitForSelector(".widget p:has-text('repo-look-over.md')", { state: "detached" });
    expect(
      actions.file("repository", "repo-look-over", { change: REPO_CHANGE, repository: REPO }),
    ).toBeUndefined();

    // The block creates from the template picker too: the copy lands in the checkout.
    await page.locator(".widget h4", { hasText: REPO }).getByRole("button", { name: "New" }).click();
    await page.waitForSelector("dialog.template-picker");
    await page.locator(".template-choice", { hasText: "Send PLAN.md instructions" }).click();
    await page.getByLabel("new action id").fill("repo-copy");
    await page.getByRole("button", { name: "Create" }).click();
    await page.waitForSelector(".actions-page.editing");
    expect(
      actions.file("repository", "repo-copy", { change: REPO_CHANGE, repository: REPO })?.repository,
    ).toBe(REPO);
  },
  60_000,
);
