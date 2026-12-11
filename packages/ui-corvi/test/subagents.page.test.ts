import { expect, test } from "bun:test";
import { Result } from "effect";
import type { Page } from "playwright";
import { parseSubagentProfileFile } from "@corvi/agents/subagent-profile";
import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import { editorLoaded, editorText, fillEditor } from "./page/editor.ts";
import { fakeChanges } from "./page/changes.ts";
import { fakeFileStore, shippedFiles, type FakeFileStore, type ParsedFile } from "./page/files.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * The Subagents page through the page: a profile file is edited in the editor's frame — the
 * Markdown source in the shared editor, not a textarea — with the fields' documentation docked
 * to its right. The field vocabulary itself is pinned in packages/agents/test/fields.test.ts and subagentProfile.test.ts,
 * and the server's file store in apps/server/test/subagents.test.ts; this is the product surface.
 *
 * The fake keeps the files (`page/files.ts`), parsed by the profiles' own parser, so a write the
 * server would refuse is refused here with the same reasons.
 */
const { usable, open } = await usePageHarness("subagents");

const source = [
  "---",
  "label: Mine",
  "harness: pi",
  "model: zai/glm-5.3-flash",
  "phases:",
  "  - Implementation",
  "---",
  "Review {prompt}",
  "",
].join("\n");

/** A profile file as the server lists it: its label and switch, or why it is not a profile. */
const parse = (text: string): ParsedFile => {
  const parsed = parseSubagentProfileFile(text);
  return Result.isSuccess(parsed)
    ? { label: parsed.success.label, ...(parsed.success.enabled === false ? { enabled: false } : {}) }
    : { problems: parsed.failure.reasons };
};

const REPO_CHANGE = "PROJ-repo-page";
const REPO = "repo";

/** A fresh install's profiles — the shipped reviewer and its global copy, off — and `mine.md`; a
 * change whose one checkout carries a good profile and a broken one. */
const profileFiles = (): FakeFileStore => {
  const shipped = shippedFiles(builtinSubagentProfilesDir());
  return fakeFileStore(
    "/api/subagents/files",
    "subagents",
    [
      ...shipped,
      ...shipped.map((file) => ({ ...file, scope: "global" as const })),
      { scope: "global", id: "mine", text: source },
      {
        scope: "repository",
        change: REPO_CHANGE,
        repository: REPO,
        id: "broken",
        text: "---\nlabel: X\nharness: cursor\n---\nbody\n",
      },
      { scope: "repository", change: REPO_CHANGE, repository: REPO, id: "repo-mine", text: source },
    ],
    { parse, repositories: { route: "subagent-files", checkouts: { [REPO_CHANGE]: [REPO] } } },
  );
};

/** The Subagents page over a fresh store, and the store. A finished change with its own record is
 * among the changes: the Repositories block must not offer it (decision 9). */
const openSubagents = async (): Promise<{ page: Page; profiles: FakeFileStore }> => {
  const profiles = profileFiles();
  const changes = fakeChanges([
    { id: REPO_CHANGE, title: "Repo page", state: "Implementation" },
    { id: "PROJ-done-page", title: "Done page", state: "Completed" },
  ]);
  const page = await open("/subagents", {
    handle: (request) => profiles.handle(request) ?? changes.handle(request),
  });
  await page.waitForSelector(".subagents-page");
  return { page, profiles };
};

const editMine = async (page: Page): Promise<void> => {
  await page.locator(".widget p", { hasText: "mine.md" }).getByRole("button", { name: "Edit" }).click();
  await page.waitForSelector(".subagents-page.editing");
  await editorLoaded(page.locator(".md-editor"));
};

test.skipIf(!usable)(
  "a profile is edited in the editor's frame, its fields documented beside it",
  async () => {
    const { page } = await openSubagents();
    await editMine(page);

    expect(await editorText(page.locator(".md-editor"))).toBe(source);
    expect(await page.locator(".subagents-page textarea").count()).toBe(0);

    // Every field the vocabulary has is documented, named as the file names it.
    const names = await page.locator(".action-docs .field h4 code").allTextContents();
    expect(names).toEqual([
      "label",
      "harness",
      "basedOnHarnessProfile",
      "model",
      "effort",
      "enabledModels",
      "instructions",
      "extensions",
      "skills",
      "packages",
      "mcp",
      "phases",
      "enabled",
      "body",
    ]);
    // The program is the closed vocabulary; the profile it is based on is a free reference.
    const harness = page.locator(".action-docs .field").filter({ hasText: /^harness/ });
    expect(await harness.locator(".values code").allTextContents()).toEqual([
      "pi",
      "opencode",
      "claude",
      "antigravity",
    ]);
    const based = page.locator(".action-docs .field").filter({ hasText: /^basedOnHarnessProfile/ });
    expect(await based.textContent()).toContain("harness profile id");
  },
  60_000,
);

test.skipIf(!usable)(
  "New offers the built-ins as templates, and a copy lands in the scope",
  async () => {
    const { page, profiles } = await openSubagents();
    // The shipped profile is the user's global copy (turned off), and a template in the create
    // flow; its own row only shows on asking.
    expect(await page.locator(".widget h3", { hasText: "Built-in" }).count()).toBe(0);
    const copy = page
      .locator(".subagents-page .widget")
      .filter({ has: page.locator("h3", { hasText: /^Global/ }) })
      .locator(".file-row", { hasText: "reviewer.md" });
    expect(await copy.getByRole("switch").isChecked()).toBe(false);

    // Blank: the id typed, the smallest file that parses.
    await page.locator(".widget", { hasText: "Global" }).getByRole("button", { name: "New" }).click();
    await page.waitForSelector("dialog.template-picker");
    await page.getByLabel("new profile id").fill("blank-one");
    await page.getByRole("button", { name: "Create" }).click();
    await page.waitForSelector(".subagents-page.editing");
    await page.getByRole("button", { name: "Cancel" }).click();

    // The built-in as a template — in the workspace, since Global already holds its copy: its
    // label and one-line description in the row, its text in the preview, and the id
    // defaulting to the template's own.
    await page
      .locator(".widget", { hasText: "Default workspace" })
      .getByRole("button", { name: "New" })
      .click();
    await page.waitForSelector("dialog.template-picker");
    const choice = page.locator(".template-choice", { hasText: "Reviewer" });
    expect((await choice.textContent()) ?? "").toContain("Review the change");
    await choice.click();
    expect((await page.locator(".template-preview").textContent()) ?? "").toContain("Review the change");
    await page.getByRole("button", { name: "Create" }).click();
    await page.waitForSelector(".subagents-page.editing");

    // The copy lands in the workspace with the template's id, beside the global copy; the
    // shipped one stays listed apart from both. Made from the template, it starts on: the
    // shipped file's `enabled: false` is not copied.
    const made = profiles.file("workspace", "reviewer");
    expect(made).toBeDefined();
    expect(parse(made!.text).enabled).toBeUndefined();
    expect(profiles.file("global", "reviewer")).toBeDefined();
    expect(profiles.file("builtin", "reviewer")).toBeDefined();
    expect(profiles.file("global", "blank-one")).toBeDefined();
  },
  60_000,
);

test.skipIf(!usable)(
  "the shipped profile is a global copy turned off; Show built-ins copies it back",
  async () => {
    const { page } = await openSubagents();
    page.on("dialog", (dialog) => void dialog.accept());
    const global = page
      .locator(".subagents-page .widget")
      .filter({ has: page.locator("h3", { hasText: /^Global/ }) });
    const copy = global.locator(".file-row", { hasText: "reviewer.md" });
    await copy.waitFor();
    expect(await copy.textContent()).toContain("off");
    expect(await page.locator(".widget.builtins").count()).toBe(0);

    // Deleted from global, it is gone — until it is copied back from the built-ins, still off.
    await copy.locator("button", { hasText: "Delete" }).click();
    await copy.waitFor({ state: "detached" });
    await page.locator("header label.check", { hasText: "Show built-ins" }).click();
    const shipped = page.locator(".widget.builtins .file-row", { hasText: "reviewer.md" });
    await shipped.locator("button", { hasText: "Copy to global" }).click();
    await copy.waitFor();
    expect(await shipped.textContent()).toContain("in global");
    expect(await copy.getByRole("switch").isChecked()).toBe(false);
  },
  60_000,
);

test.skipIf(!usable)(
  "a write that is not a profile is refused, and says why",
  async () => {
    const { page, profiles } = await openSubagents();
    await editMine(page);
    await fillEditor(page.locator(".md-editor"), "no frontmatter at all");
    await page.getByRole("button", { name: "Save" }).click();

    // Still in the editor — a refused write is nothing but the notice and the text to fix.
    await page.locator(".subagents-page header .summary", { hasText: "frontmatter" }).waitFor();
    expect(await page.locator(".subagents-page.editing").count()).toBe(1);
    expect(profiles.file("global", "mine")?.text).toBe(source);
  },
  60_000,
);

test.skipIf(!usable)(
  "the Repositories block lists a change's checkout files, and creates, edits and deletes one",
  async () => {
    // A change with one checkout holding a good profile and a broken one: the block shows what
    // the change's checkouts carry — problems and all, never hidden.
    const { page, profiles } = await openSubagents();
    await page.locator('select[aria-label="change"]').selectOption({ label: "Repo page" });
    await page.waitForSelector(`h4:text-is("${REPO}")`);
    // Only active changes are offered: the completed one is not in the dropdown.
    const options = await page.locator('select[aria-label="change"] option').allTextContents();
    expect(options).toContain("Repo page");
    expect(options).not.toContain("Done page");

    // The good row and the broken one with its reasons, both in the repository's block.
    expect(await page.locator(".widget p", { hasText: "repo-mine.md" }).count()).toBe(1);
    expect((await page.locator(".widget p", { hasText: "broken.md" }).textContent()) ?? "").toContain(
      "harness",
    );

    // Editing the checkout's file is the same editor's frame; Save writes the checkout file.
    const edited = ["---", "label: Edited", "harness: pi", "---", "Edited body", ""].join("\n");
    await page
      .locator(".widget p", { hasText: "repo-mine.md" })
      .getByRole("button", { name: "Edit" })
      .click();
    await page.waitForSelector(".subagents-page.editing");
    await editorLoaded(page.locator(".md-editor"));
    await fillEditor(page.locator(".md-editor"), edited);
    await page.getByRole("button", { name: "Save" }).click();
    await page.waitForSelector(".subagents-page:not(.editing)");
    expect(profiles.file("repository", "repo-mine", { change: REPO_CHANGE, repository: REPO })?.text).toBe(
      edited,
    );

    // Delete asks, and takes the checkout's file away with it.
    page.on("dialog", (dialog) => void dialog.accept());
    await page
      .locator(".widget p", { hasText: "repo-mine.md" })
      .getByRole("button", { name: "Delete" })
      .click();
    await page.waitForSelector(".widget p:has-text('repo-mine.md')", { state: "detached" });
    expect(
      profiles.file("repository", "repo-mine", { change: REPO_CHANGE, repository: REPO }),
    ).toBeUndefined();

    // The block creates from the template picker too (decision 14): the copy lands in the
    // checkout.
    await page.locator(".widget h4", { hasText: REPO }).getByRole("button", { name: "New" }).click();
    await page.waitForSelector("dialog.template-picker");
    await page.locator(".template-choice", { hasText: "Reviewer" }).click();
    await page.getByLabel("new profile id").fill("repo-copy");
    await page.getByRole("button", { name: "Create" }).click();
    await page.waitForSelector(".subagents-page.editing");
    expect(
      profiles.file("repository", "repo-copy", { change: REPO_CHANGE, repository: REPO })?.repository,
    ).toBe(REPO);
  },
  60_000,
);
