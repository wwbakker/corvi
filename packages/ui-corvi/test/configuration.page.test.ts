import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import { budget, until } from "@corvi/test-support/wait";
import { editorLoaded, editorText, fillEditor } from "./page/editor.ts";
import { fakeConfigFiles, type FakeConfigFiles } from "./page/configFiles.ts";
import { configRow, openConfigFile } from "./page/configuration.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeRequest } from "./page/server.ts";

/**
 * The Configuration view through the page: one tree with the shipped files (Built-in) and each
 * workspace a folder at its top, a typed file opening in its type's editor with the fields
 * documented beside it, a built-in one read-only with a copy to a workspace, a file that does not
 * read marked with why, turning a file off and on from its row, a new file from its type's starter,
 * a rename that other files name asking whether to rewrite them, a copy to another workspace, a
 * delete, a copy compared with its built-in, the question before leaving with unsaved edits, and a save answered after more was typed or
 * another file opened. The routes behind it —
 * the index, the references, the move that rewrites them — are the server's
 * (`apps/server/test/configFiles.test.ts`); the fake keeps the files and reads them with each
 * type's own parser (`page/configFiles.ts`).
 */
const { usable, open, fake } = await usePageHarness("configuration");

const source = [
  "---",
  "label: Review",
  "target: active",
  "phases:",
  "  - Verification",
  "---",
  "Look it over, then send it.",
  "",
].join("\n");
const REVIEW = "default/prompts/look-over.prompt.md";
/** The default workspace, where these tests' own files are. */
const HOME = { workspace: "default" } as const;
/** A second local workspace, for a copy or a move out of the first. */
const TEAM = { workspace: "team" } as const;

const subagent = "---\nlabel: Mine\nharness: pi\n---\nReview {prompt}\n";

/** The default workspace with `look-over.prompt.md`, a subagent profile and a script, and a second
 * workspace with nothing in it yet. */
const configFiles = (): FakeConfigFiles =>
  fakeConfigFiles({
    workspaces: {
      default: [
        ["prompts/look-over.prompt.md", source],
        ["subagents/mine.subagent.md", subagent],
        ["tools/setup.script.md", "---\nlabel: Set up\ntarget: new\n---\nbun install\n"],
      ],
      team: [],
    },
  });

/** Both local workspaces, as `/api/workspaces` lists them. */
const WORKSPACES = {
  workspaces: [
    { id: "default", name: "Default workspace" },
    { id: "team", name: "Team" },
  ],
  platform: "linux",
} as WorkspacesResponseDto;

const openConfiguration = async (
  files: FakeConfigFiles = configFiles(),
): Promise<{ page: Page; files: FakeConfigFiles }> => {
  const page = await open("/configuration", {
    answers: { "/api/workspaces": WORKSPACES },
    handle: files.handle,
  });
  await configRow(page, "default").waitFor();
  return { page, files };
};

const editor = (page: Page): Locator => page.locator(".configuration-editor .md-editor");

/** The comparison's Unified | Side by side switch. */
const compareLayout = (page: Page): Locator => page.getByRole("group", { name: "comparison layout" });

const openReview = async (page: Page): Promise<void> => {
  await openConfigFile(page, REVIEW);
  await editorLoaded(editor(page));
};

/** Run an item of a row's context menu. */
const menu = async (page: Page, path: string, item: string): Promise<void> => {
  await configRow(page, path).click({ button: "right" });
  await page.locator('[role="menu"] [role="menuitem"]', { hasText: item }).click();
};

const requests = (method: string, path: string): readonly FakeRequest[] =>
  fake().requests.filter((request) => request.method === method && request.path === path);

test.skipIf(!usable)(
  "the shipped files and each workspace are folders of one tree, and a file opens in its type's editor",
  async () => {
    const { page } = await openConfiguration();
    // Built-in and the workspaces by name; Built-in holds the shipped files flat, by name.
    expect((await configRow(page, "default").innerText()).trim()).toBe("Default workspace");
    const rows = (): Promise<(string | null)[]> =>
      page
        .locator(".configuration-tree .fb-tree [role='treeitem']")
        .evaluateAll((found) => found.map((row) => row.getAttribute("data-path")));
    expect(await rows()).toEqual(["Built-in", "default", "team"]);
    await configRow(page, "Built-in").click();
    await configRow(page, "Built-in/plan.step.md").waitFor();
    const shipped = await rows();
    for (const name of ["brief.prompt.md", "reviewer.subagent.md", "pi.harness.md", "feature.workflow.yaml"])
      expect(shipped).toContain(`Built-in/${name}`);
    expect(shipped.filter((path) => path?.startsWith("Built-in/") && path.split("/").length > 2)).toEqual([]);

    // A prompt, by its extension: the Markdown source with a prompt's fields documented, and none of
    // a script's.
    await openReview(page);
    expect(await editorText(editor(page))).toBe(source);
    const fieldNames = (): Promise<string[]> => page.locator(".field-docs .field h4 code").allTextContents();
    const fields = await fieldNames();
    for (const name of ["label", "target", "start", "submit", "phases", "enabled", "body"])
      expect(fields).toContain(name);
    for (const name of ["notify", "keepOpen", "onCreate", "kind"]) expect(fields).not.toContain(name);
    for (const control of ["Hide docs", "Cancel", "Save", "Delete"]) {
      await page.getByRole("button", { name: control }).waitFor();
    }

    // A subagent profile: its own fields.
    await openConfigFile(page, "default/subagents/mine.subagent.md");
    await page.locator(".field-docs .field h4 code", { hasText: "harness" }).first().waitFor();

    // A workspace's file, wherever it is in its folder: a script, with a script's fields and none of
    // a prompt's.
    await openConfigFile(page, "default/tools/setup.script.md");
    await editorLoaded(editor(page));
    expect(await editorText(editor(page))).toContain("bun install");
    await page.locator(".field-docs .field h4 code", { hasText: "onCreate" }).first().waitFor();
    const scriptFields = await fieldNames();
    for (const name of ["label", "target", "phases", "notify", "keepOpen", "onCreate", "enabled", "body"])
      expect(scriptFields).toContain(name);
    for (const name of ["start", "submit", "kind"]) expect(scriptFields).not.toContain(name);
  },
  60_000,
);

test.skipIf(!usable)(
  "in leader mode each of the browser's controls has a letter of its own",
  async () => {
    const { page } = await openConfiguration();
    // With the cursor in a workspace: nothing is made at the top, so New file has no key there.
    await configRow(page, "default").click();
    await configRow(page, "default/prompts").waitFor();
    await page.keyboard.press("Control+Space");
    await page.waitForFunction(() => {
      const shown = [...document.querySelectorAll(".leader-key")].map((key) => key.textContent);
      return ["A", "S", "D", "F"].every((key) => shown.includes(key));
    });
    // The path, then New file.
    await page.keyboard.press("s");
    await page.locator(".configuration-tree .fb-name-field input:focus").waitFor();
    await page.waitForSelector(".leader-layer", { state: "detached" });
  },
  45_000,
);

test.skipIf(!usable)(
  "a built-in file opens read-only, and Copy to a workspace makes the copy there and opens it",
  async () => {
    const { page, files } = await openConfiguration();
    await openConfigFile(page, "Built-in/reviewer.subagent.md");
    const view = page.locator(".configuration-editor");
    await view
      .locator(".cm-content")
      .first()
      .waitFor({ timeout: budget(10_000) });
    // Read-only: no Save, no Delete, and the editor takes no typing.
    expect(await page.getByRole("button", { name: "Save", exact: true }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Delete", exact: true }).count()).toBe(0);
    expect(await view.locator(".cm-content").first().getAttribute("contenteditable")).toBe("false");
    expect(await view.innerText()).toContain("builtin:reviewer");

    // The row's menu changes nothing here: no Turn off, and Rename and Delete disabled. What it
    // offers is the copies.
    await configRow(page, "Built-in/reviewer.subagent.md").click({ button: "right" });
    const items = page.locator('[role="menu"] [role="menuitem"]');
    await items.first().waitFor();
    const labels = await items.allInnerTexts();
    expect(labels.some((one) => one.includes("Turn off"))).toBe(false);
    for (const item of ["Rename", "Delete"])
      expect(await items.filter({ hasText: item }).isDisabled()).toBe(true);
    for (const item of ["Copy to Default workspace", "Copy to Team"])
      expect(await items.filter({ hasText: item }).isDisabled()).toBe(false);
    await page.keyboard.press("Escape");

    // From the view: the copy has the same name, so it shadows the built-in, and opens.
    await view.getByRole("button", { name: "Copy to Team" }).click();
    const shipped = files.text("builtin", "reviewer.subagent.md");
    await until(async () => files.text(TEAM, "reviewer.subagent.md"), shipped, budget(10_000));
    await configRow(page, "team/reviewer.subagent.md").waitFor();
    await page.getByRole("button", { name: "Save", exact: true }).waitFor();
    // The copy is open, and the page says where it went.
    await page
      .locator(".configuration-page > .page-chrome .summary", {
        hasText: "Copied to Team as reviewer.subagent.md",
      })
      .waitFor({ timeout: budget(10_000) });
    // A harness profile too: the same name, the same text, marked as a copy.
    await menu(page, "Built-in/claude.harness.md", "Copy to Default workspace");
    await until(
      async () => files.text(HOME, "claude.harness.md"),
      files.text("builtin", "claude.harness.md"),
      budget(10_000),
    );
    await configRow(page, "default").click();
    await configRow(page, "default/claude.harness.md").locator(".fb-mark", { hasText: "copy" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a workspace file that hides a built-in says so, the built-in says where, and Reset to built-in brings it back",
  async () => {
    const { page, files } = await openConfiguration();
    page.on("dialog", (dialog) => void dialog.accept());
    const BRIEF = "Built-in/brief.prompt.md";
    const copy = configRow(page, "team/brief.prompt.md");
    await openConfigFile(page, BRIEF);
    expect(await configRow(page, BRIEF).getAttribute("class")).not.toContain("fb-dimmed");

    // Copied to Team: the copy is marked as the same as shipped, and the built-in is drawn faint,
    // saying where it is hidden, also in its view.
    await menu(page, BRIEF, "Copy to Team");
    await configRow(page, "team").click();
    await copy.waitFor({ timeout: budget(10_000) });
    await until(
      async () => ((await copy.getAttribute("title")) ?? "").includes("same as shipped"),
      true,
      budget(10_000),
    );
    await until(
      async () => ((await configRow(page, BRIEF).getAttribute("class")) ?? "").includes("fb-dimmed"),
      true,
      budget(10_000),
    );
    expect(await configRow(page, BRIEF).getAttribute("title")).toContain("hidden in Team by brief.prompt.md");
    await configRow(page, BRIEF).click();
    await page
      .locator(".builtin-hidden", { hasText: "Team: brief.prompt.md" })
      .waitFor({ timeout: budget(10_000) });

    // Edited and saved: "edited", and the editor says what it hides.
    await copy.click();
    await editorLoaded(editor(page));
    const edited = `${files.text(TEAM, "brief.prompt.md") ?? ""}One more line.\n`;
    await fillEditor(editor(page), edited);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => files.text(TEAM, "brief.prompt.md"), edited, budget(10_000));
    await until(
      async () => ((await copy.getAttribute("title")) ?? "").includes("hides builtin:brief — edited"),
      true,
      budget(10_000),
    );
    await page.locator(".configuration-editor", { hasText: "This file hides builtin:brief" }).waitFor();

    // Open the built-in, from the copy's menu: the built-in, with the way back to the copy.
    await menu(page, "team/brief.prompt.md", "Open the built-in");
    const view = page.locator(".configuration-editor", { hasText: "builtin:brief" });
    await view.getByRole("button", { name: "Copy to Team" }).waitFor();
    await view.getByRole("button", { name: /^Back to/ }).click();
    await page.locator(".configuration-editor", { hasText: "This file hides builtin:brief" }).waitFor();

    // Reset: the copy goes, and the built-in is read again.
    await menu(page, "team/brief.prompt.md", "Reset to built-in");
    await until(async () => files.text(TEAM, "brief.prompt.md") === undefined, true, budget(10_000));
    await until(
      async () => ((await configRow(page, BRIEF).getAttribute("class")) ?? "").includes("fb-dimmed"),
      false,
      budget(10_000),
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a copy is compared with its built-in in the editor, and takes back the lines chosen",
  async () => {
    const { page, files } = await openConfiguration();
    const PLAN = "team/plan.step.md";
    const shipped = files.text("builtin", "plan.step.md") ?? "";
    await configRow(page, "Built-in").click();
    await menu(page, "Built-in/plan.step.md", "Copy to Team");
    await until(async () => files.text(TEAM, "plan.step.md"), shipped, budget(10_000));
    await openConfigFile(page, PLAN);
    await editorLoaded(editor(page));
    // Two edits, the first line and the last, saved.
    const edited = `${shipped.replace("---\n", "---\n# Ours.\n")}One more line.\n`;
    await fillEditor(editor(page), edited);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => files.text(TEAM, "plan.step.md"), edited, budget(10_000));

    // From the link above the editor: the two differences, each with its button.
    const compare = page.locator(".configuration-editor .compare-view");
    await page.getByRole("button", { name: "Compare with the built-in" }).click();
    const take = compare.getByRole("button", { name: "Use the built-in's" });
    await until(() => take.count(), 2, budget(10_000));
    await compare.locator(".cm-changedLine", { hasText: "# Ours." }).waitFor();
    // The first taken back: that difference alone goes, and nothing is written until Save.
    await take.first().click();
    await until(() => take.count(), 1, budget(10_000));
    expect(files.text(TEAM, "plan.step.md")).toBe(edited);
    // Back to the editor, the draft is as it was left; compared again from the row's menu, too.
    await page.getByRole("button", { name: "Back to the editor" }).click();
    await editorLoaded(editor(page));
    expect(await editorText(editor(page))).not.toContain("# Ours.");
    await menu(page, PLAN, "Compare with the built-in");
    await until(() => take.count(), 1, budget(10_000));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => files.text(TEAM, "plan.step.md"), `${shipped}One more line.\n`, budget(10_000));
    // The last one: nothing differs, and it says so.
    await take.first().click();
    await page.getByText("No differences").waitFor();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => files.text(TEAM, "plan.step.md"), shipped, budget(10_000));

    // Another file opened ends it, and coming back opens the editor.
    await openConfigFile(page, REVIEW);
    await compare.waitFor({ state: "detached" });
    await openConfigFile(page, PLAN);
    await page.getByRole("button", { name: "Compare with the built-in" }).waitFor();
    expect(await compare.count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a copy is compared side by side with its built-in, on the same draft, and the layout is remembered",
  async () => {
    const { page, files } = await openConfiguration();
    const PLAN = "team/plan.step.md";
    const shipped = files.text("builtin", "plan.step.md") ?? "";
    const edited = `${shipped.replace("---\n", "---\n# Ours.\n")}One more line.\n`;
    files.write(TEAM, "plan.step.md", edited);
    await page.reload();
    await configRow(page, "team").click();
    await menu(page, PLAN, "Compare with the built-in");
    const compare = page.locator(".configuration-editor .compare-view");
    const layout = (name: string): Locator => compareLayout(page).getByRole("button", { name });
    const take = compare.getByRole("button", { name: "Use the built-in's" });
    await until(() => take.count(), 2, budget(10_000));
    expect(await layout("Unified").getAttribute("aria-pressed")).toBe("true");
    await layout("Side by side").click();

    // The built-in's on the left, not to be edited; the file's on the right.
    const left = compare.locator(".cm-merge-a");
    const right = compare.locator(".cm-merge-b");
    await right.locator(".cm-changedLine", { hasText: "# Ours." }).waitFor();
    expect(await left.locator(".cm-content").getAttribute("contenteditable")).toBe("false");
    expect(await left.getByText("# Ours.").count()).toBe(0);
    await until(() => take.count(), 2, budget(10_000));
    // Only the main button takes the lines; a key on the button does too.
    await take.first().click({ button: "right" });
    expect(await take.count()).toBe(2);
    await take.first().press("Enter");
    await until(() => take.count(), 1, budget(10_000));
    expect(files.text(TEAM, "plan.step.md")).toBe(edited);
    // What is typed here is the draft the other layout shows, and the one Save writes.
    await right.locator(".cm-line", { hasText: "One more line." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" And this.");
    await layout("Unified").click();
    await compare.locator(".cm-changedLine", { hasText: "One more line. And this." }).waitFor();
    await layout("Side by side").click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(
      async () => files.text(TEAM, "plan.step.md"),
      `${shipped}One more line. And this.\n`,
      budget(10_000),
    );
    // Typed in the unified text, it is in this one; Cancel drops it here too.
    await layout("Unified").click();
    await compare.locator(".cm-line", { hasText: "And this." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Not kept.");
    await layout("Side by side").click();
    await right.locator(".cm-line", { hasText: "Not kept." }).waitFor();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await right.locator(".cm-line", { hasText: "Not kept." }).waitFor({ state: "detached" });
    await right.locator(".cm-line", { hasText: "One more line. And this." }).waitFor();
    await take.first().click();
    await page.getByText("No differences").waitFor();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => files.text(TEAM, "plan.step.md"), shipped, budget(10_000));

    // The next comparison opens the way this one was left.
    await page.getByRole("button", { name: "Back to the editor" }).click();
    files.write(TEAM, "plan.step.md", edited);
    await page.reload();
    await configRow(page, "team").click();
    await menu(page, PLAN, "Compare with the built-in");
    await right.waitFor();
    expect(await layout("Side by side").getAttribute("aria-pressed")).toBe("true");
  },
  60_000,
);

test.skipIf(!usable)(
  "a workflow template and a harness profile are compared as text, opened from the row's menu",
  async () => {
    const { page, files } = await openConfiguration();
    for (const [name, from, to] of [
      ["feature.workflow.yaml", "label: ", "label: Our "],
      ["claude.harness.md", "harness: claude\n", "harness: claude\neffort: high\n"],
    ] as const) {
      const shipped = files.text("builtin", name) ?? "";
      const ours = shipped.replace(from, to);
      expect(ours).not.toBe(shipped);
      files.write(TEAM, name, ours);
      await page.reload();
      await configRow(page, "team").click();
      await configRow(page, `team/${name}`).locator(".fb-mark", { hasText: "edited" }).waitFor();
      await menu(page, `team/${name}`, "Compare with the built-in");
      const take = page.locator(".compare-view").getByRole("button", { name: "Use the built-in's" });
      await until(() => take.count(), 1, budget(10_000));
      await take.click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await until(async () => files.text(TEAM, name), shipped, budget(10_000));
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "Save writes the file against the revision it read; one that does not read is marked with why",
  async () => {
    const { page, files } = await openConfiguration();
    await openReview(page);
    const typed = "---\nlabel: Review it\ntarget: active\n---\nLook it over.\n";
    await fillEditor(editor(page), typed);
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => files.text(HOME, "prompts/look-over.prompt.md"), typed, budget(10_000));
    expect(requests("PUT", "/api/files/save").at(-1)?.body).toMatchObject({
      root: { _tag: "workspace", workspace: "default" },
      file: "prompts/look-over.prompt.md",
      text: typed,
    });
    expect(
      (requests("PUT", "/api/files/save").at(-1)?.body as { baseRevision?: string }).baseRevision,
    ).toBeDefined();

    // A file is a file: what does not read is saved all the same, and its row says why.
    await fillEditor(editor(page), "no frontmatter at all");
    await page.getByRole("button", { name: "Save" }).click();
    await until(
      async () => files.text(HOME, "prompts/look-over.prompt.md"),
      "no frontmatter at all",
      budget(10_000),
    );
    // The mark counts what is wrong; the row's title says it.
    const mark = configRow(page, REVIEW).locator(".fb-mark");
    await until(async () => (await mark.count()) > 0 && (await mark.innerText()).trim(), "1", budget(10_000));
    expect(await configRow(page, REVIEW).getAttribute("title")).toContain("frontmatter");
  },
  60_000,
);

test.skipIf(!usable)(
  "leaving with unsaved edits asks first, and Save and leave writes them on the way out",
  async () => {
    const { page, files } = await openConfiguration();
    const prompt = page.locator("dialog", { hasText: "Unsaved changes to prompts/look-over.prompt.md" });
    await openReview(page);
    const guarded = "---\nlabel: Guarded\ntarget: active\n---\nHold these edits.\n";
    await fillEditor(editor(page), guarded);

    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await prompt.waitFor();
    await page.getByRole("button", { name: "Stay", exact: true }).click();
    await prompt.waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe("/configuration");
    expect(await editorText(editor(page))).toBe(guarded);

    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await prompt.waitFor();
    await page.getByRole("button", { name: "Save and leave", exact: true }).click();
    await page.waitForFunction(() => location.pathname === "/");
    expect(files.text(HOME, "prompts/look-over.prompt.md")).toBe(guarded);
  },
  60_000,
);

/** The Configuration view with the first save held: `sent` once it has arrived, then answered when
 * `land` is called. */
const openHeldSave = async (): Promise<{
  readonly page: Page;
  readonly files: FakeConfigFiles;
  readonly sent: Promise<void>;
  readonly land: () => void;
}> => {
  const files = configFiles();
  const sent = Promise.withResolvers<void>();
  const landing = Promise.withResolvers<void>();
  const page = await open("/configuration", {
    answers: { "/api/workspaces": WORKSPACES },
    handle: async (request) => {
      if (request.method === "PUT" && request.path === "/api/files/save") {
        sent.resolve();
        await landing.promise;
      }
      return files.handle(request);
    },
  });
  await configRow(page, "default").waitFor();
  return { page, files, sent: sent.promise, land: landing.resolve };
};

/** Type at the end of the open file. */
const typeAtEnd = async (page: Page, text: string): Promise<void> => {
  await editor(page).locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
};

test.skipIf(!usable)(
  "what is typed while a save is on its way stays, unsaved, and the next save writes it",
  async () => {
    const { page, files, sent, land } = await openHeldSave();
    await openReview(page);
    const save = page.getByRole("button", { name: "Save", exact: true });
    const onDisk = (): string => files.text(HOME, "prompts/look-over.prompt.md") ?? "";
    await typeAtEnd(page, "First.");
    await save.click();
    await sent;
    await typeAtEnd(page, " Second.");
    land();
    await page.getByText("Saved prompts/look-over.prompt.md").waitFor({ timeout: budget(10_000) });
    expect(onDisk()).toContain("First.");
    expect(onDisk()).not.toContain("Second.");
    expect(await editorText(editor(page))).toContain("First. Second.");

    // Against the revision the first save made, so it is not refused.
    await save.click();
    await until(async () => onDisk().includes("First. Second."), true, budget(10_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "a second Save while one is on its way sends nothing, and Cancel waits for it",
  async () => {
    const { page, files, sent, land } = await openHeldSave();
    await openReview(page);
    await typeAtEnd(page, "Once.");
    const save = page.getByRole("button", { name: "Save", exact: true });
    // Two clicks in one turn, as a fast double click whose second arrives before the page redraws.
    await save.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await sent;
    const saving = page.getByRole("button", { name: "Saving…", exact: true });
    await saving.waitFor();
    expect(await saving.isDisabled()).toBe(true);
    for (const name of ["Cancel", "Delete"])
      expect(await page.getByRole("button", { name, exact: true }).isDisabled()).toBe(true);
    land();
    await page.getByText("Saved prompts/look-over.prompt.md").waitFor({ timeout: budget(10_000) });
    await save.waitFor();
    expect(requests("PUT", "/api/files/save")).toHaveLength(1);
    expect(await page.getByText("changed on disk").count()).toBe(0);
    expect(files.text(HOME, "prompts/look-over.prompt.md")).toContain("Once.");
    expect(await editorText(editor(page))).toContain("Once.");
  },
  60_000,
);

test.skipIf(!usable)(
  "Save and leave during a save waits for it, then writes what was typed since",
  async () => {
    const { page, files, sent, land } = await openHeldSave();
    await openReview(page);
    await typeAtEnd(page, "First.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await sent;
    await typeAtEnd(page, " Second.");
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await page.getByRole("button", { name: "Save and leave", exact: true }).click();
    land();
    await page.waitForFunction(() => location.pathname === "/");
    expect(files.text(HOME, "prompts/look-over.prompt.md")).toContain("First. Second.");
    expect(requests("PUT", "/api/files/save")).toHaveLength(2);
  },
  60_000,
);

test.skipIf(!usable)(
  "the same file read again during its save is read after it",
  async () => {
    const { page, sent, land } = await openHeldSave();
    await openReview(page);
    await typeAtEnd(page, "Kept.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await sent;
    const reads = (): number => requests("GET", "/api/files/read").length;
    const before = reads();
    page.once("dialog", (dialog) => void dialog.accept());
    await configRow(page, REVIEW).click();
    land();
    await until(async () => reads() > before, true, budget(10_000));
    await page.getByRole("button", { name: "Save", exact: true }).waitFor();
    expect(await editorText(editor(page))).toContain("Kept.");
    // Nothing left unsaved: leaving asks nothing.
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await page.waitForFunction(() => location.pathname === "/");
  },
  60_000,
);

test.skipIf(!usable)(
  "a save that lands after another file was opened leaves that one open",
  async () => {
    const { page, sent, land } = await openHeldSave();
    await openReview(page);
    await typeAtEnd(page, "First.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await sent;
    // Not saved yet, so leaving it is asked.
    page.once("dialog", (dialog) => void dialog.accept());
    await openConfigFile(page, "default/tools/setup.script.md");
    const openPath = page.locator(".configuration-editor .hint code").first();
    await until(async () => openPath.innerText(), "tools/setup.script.md", budget(10_000));
    await editorLoaded(editor(page));
    land();
    await page.getByText("Saved prompts/look-over.prompt.md").waitFor({ timeout: budget(10_000) });
    expect(await openPath.innerText()).toBe("tools/setup.script.md");
    expect(await editorText(editor(page))).toContain("bun install");
  },
  60_000,
);

test.skipIf(!usable)(
  "a row's menu turns a file off and on again, rewriting only its enabled field",
  async () => {
    const { page, files } = await openConfiguration();
    await configRow(page, "default").click();
    await configRow(page, "default/prompts").click();
    await configRow(page, REVIEW).waitFor();
    await menu(page, REVIEW, "Turn off");
    await until(
      async () => files.text(HOME, "prompts/look-over.prompt.md")?.includes("enabled: false"),
      true,
      budget(10_000),
    );
    await until(
      async () => (await configRow(page, REVIEW).getAttribute("class"))?.includes("fb-dimmed") ?? false,
      true,
      budget(10_000),
    );
    await menu(page, REVIEW, "Turn on");
    await until(async () => files.text(HOME, "prompts/look-over.prompt.md"), source, budget(10_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "New offers each type's starter in a folder, and the file lands there",
  async () => {
    const { page, files } = await openConfiguration();
    await configRow(page, "default").click();
    await menu(page, "default/subagents", "New subagent profile");
    const field = page.locator(".configuration-tree .fb-name-field input");
    await field.fill("checker.subagent.md");
    await field.press("Enter");
    await until(
      async () => files.text(HOME, "subagents/checker.subagent.md") !== undefined,
      true,
      budget(10_000),
    );
    // The starter names no harness: the subagent runs the default one.
    expect(files.text(HOME, "subagents/checker.subagent.md")).toBe("---\nlabel: new\n---\n");
  },
  60_000,
);

test.skipIf(!usable)(
  "a new container profile starts as a Containerfile that reads, documented beside it",
  async () => {
    const { page, files } = await openConfiguration();
    await configRow(page, "default").click();
    await menu(page, "default", "New container profile");
    const field = page.locator(".configuration-tree .fb-name-field input");
    await field.fill("node.container.md");
    await field.press("Enter");
    await until(async () => files.text(HOME, "node.container.md") !== undefined, true, budget(10_000));
    expect(files.text(HOME, "node.container.md")).toBe("---\nlabel: new\n---\nFROM node:24-bookworm-slim\n");
    // Its fields are documented beside the editor.
    await configRow(page, "default/node.container.md").click();
    const docs = page.getByLabel("container profile file documentation");
    await docs.waitFor({ timeout: budget(10_000) });
    expect(await docs.innerText()).toContain("Their values are given above, on this page");
  },
  60_000,
);

test.skipIf(!usable)(
  "a rename that other files name asks whether to rewrite them, and moves as answered",
  async () => {
    const { page, files } = await openConfiguration();
    files.references([
      {
        holder: "file",
        where: "workflow-templates/feature.workflow.yaml",
        value: "look-over",
        rewritten: "looked-over",
      },
    ]);
    await configRow(page, "default").click();
    await configRow(page, "default/prompts").click();
    await menu(page, REVIEW, "Rename");
    const field = page.locator(".configuration-tree .fb-name-field input");
    await field.fill("looked-over.prompt.md");
    await field.press("Enter");

    const question = page.locator("dialog.move-references-dialog");
    await question.waitFor();
    expect(await question.locator("li").allInnerTexts()).toEqual([
      "workflow-templates/feature.workflow.yaml: look-over → looked-over",
    ]);
    await question.getByRole("button", { name: "Move and rewrite" }).click();
    await until(async () => files.moves().length, 1, budget(10_000));
    expect(files.moves()).toEqual([
      { from: "prompts/look-over.prompt.md", to: "prompts/looked-over.prompt.md", rewrite: true },
    ]);
    await page.locator(".configuration-page .summary", { hasText: "1 reference rewritten" }).waitFor();

    // Leaving them moves all the same, and says so to the server.
    await menu(page, "default/prompts/looked-over.prompt.md", "Rename");
    await field.fill("again.prompt.md");
    await field.press("Enter");
    await question.getByRole("button", { name: "Move, leave them" }).click();
    await until(async () => files.moves().length, 2, budget(10_000));
    expect(files.moves()[1]).toEqual({
      from: "prompts/looked-over.prompt.md",
      to: "prompts/again.prompt.md",
      rewrite: false,
    });
  },
  60_000,
);

test.skipIf(!usable)(
  "a file is copied to another workspace from its row, and deleted from its editor",
  async () => {
    const { page, files } = await openConfiguration();
    await configRow(page, "default").click();
    await configRow(page, "default/prompts").click();
    // At the same path: the copy has the same identity there.
    await menu(page, REVIEW, "Copy to Team");
    await until(async () => files.text(TEAM, "prompts/look-over.prompt.md"), source, budget(10_000));

    page.on("dialog", (dialog) => void dialog.accept());
    await openReview(page);
    await page.getByRole("button", { name: "Delete" }).click();
    await until(async () => files.text(HOME, "prompts/look-over.prompt.md"), undefined, budget(10_000));
    await page.locator(".configuration-editor .hint", { hasText: "Open a file" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a local workspace's files are indexed before its folder is opened: what it hides is said on Built-in",
  async () => {
    const { page } = await openConfiguration();
    await configRow(page, "team").waitFor();
    // Unopened, Team is indexed all the same (a remote workspace is not: see the remote test).
    expect(await configRow(page, "team").getAttribute("aria-expanded")).not.toBe("true");
    await until(
      async () =>
        requests("GET", "/api/config/index").some((request) => request.search.get("workspace") === "team"),
      true,
      budget(10_000),
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a remote workspace's files are its own server's: read once its folder is opened, and saved there",
  async () => {
    const local = configFiles();
    // The remote server's own workspace, as its file API names it.
    const remote = fakeConfigFiles({
      workspaces: {
        theirs: [["review.prompt.md", "---\nlabel: Theirs\ntarget: active\n---\nTheir review.\n"]],
      },
    });
    const gateway = "/remote/remote";
    const page = await open("/configuration", {
      answers: {
        "/api/workspaces": {
          workspaces: [
            { id: "default", name: "Default workspace" },
            {
              id: "remote",
              name: "Remote",
              remote: { url: "http://remote.example:4100", workspace: "theirs" },
            },
          ],
          platform: "linux",
        } as WorkspacesResponseDto,
        "/api/remotes/availability": {
          instance: "configuration-test",
          revision: 1,
          availability: [{ source: "remote", status: { _tag: "available" }, generation: "g1", revision: 1 }],
        } satisfies RemoteAvailabilitySnapshotDto,
        // The remote has no changes, windows or agents of its own.
        [`${gateway}/api/changes`]: [],
        [`${gateway}/api/terminals`]: {},
        [`${gateway}/api/power`]: { phase: "disarmed", agents: [] },
      },
      handle: (request) =>
        request.path.startsWith(`${gateway}/`)
          ? remote.handle({ ...request, path: request.path.slice(gateway.length) })
          : local.handle(request),
    });
    await configRow(page, "remote").waitFor();
    const asked = (): number =>
      fake().requests.filter((request) => request.path.startsWith(`${gateway}/api/config/`)).length;
    expect(asked()).toBe(0);

    await openConfigFile(page, "remote/review.prompt.md");
    await editorLoaded(editor(page));
    expect(await editorText(editor(page))).toContain("Their review.");
    expect(asked()).toBeGreaterThan(0);
    const typed = "---\nlabel: Theirs\ntarget: active\n---\nTheir review, edited.\n";
    await fillEditor(editor(page), typed);
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => remote.text({ workspace: "theirs" }, "review.prompt.md"), typed, budget(10_000));
    // Nothing of it was written here.
    expect(local.paths({ workspace: "theirs" })).toEqual([]);
  },
  60_000,
);

test.skipIf(!usable)(
  "Built-in takes no new file, and a workspace's folder is the user's to rename",
  async () => {
    const { page } = await openConfiguration();
    const items = page.locator('[role="menu"] [role="menuitem"]');
    await configRow(page, "Built-in").click({ button: "right" });
    await items.first().waitFor();
    expect((await items.allInnerTexts()).some((one) => one.startsWith("New"))).toBe(false);
    await page.keyboard.press("Escape");
    await configRow(page, "default").click();
    await configRow(page, "default/prompts").click({ button: "right" });
    await items.first().waitFor();
    for (const item of ["Rename", "Delete", "New prompt"])
      expect(await items.filter({ hasText: item }).isDisabled()).toBe(false);
  },
  60_000,
);

test.skipIf(!usable)(
  "turning off the open file with unsaved edits turns it off in the editor, edits kept",
  async () => {
    const { page, files } = await openConfiguration();
    await openReview(page);
    const edited = "---\nlabel: Review\ntarget: active\n---\nLook it over twice.\n";
    await fillEditor(editor(page), edited);
    await menu(page, REVIEW, "Turn off");
    await until(
      async () => (await editorText(editor(page))).includes("enabled: false"),
      true,
      budget(10_000),
    );
    expect(await editorText(editor(page))).toContain("Look it over twice.");
    // Nothing was written behind the editor's back.
    expect(files.text(HOME, "prompts/look-over.prompt.md")).toBe(source);
  },
  60_000,
);

test.skipIf(!usable)(
  "the open file with unsaved edits follows a rename, edits kept, and saves at its new path",
  async () => {
    const { page, files } = await openConfiguration();
    await openReview(page);
    const edited = "---\nlabel: Review\ntarget: active\n---\nLook it over, renamed.\n";
    await fillEditor(editor(page), edited);
    await menu(page, REVIEW, "Rename");
    const field = page.locator(".configuration-tree .fb-name-field input");
    await field.fill("renamed.prompt.md");
    await field.press("Enter");
    await until(
      async () => files.text(HOME, "prompts/renamed.prompt.md") !== undefined,
      true,
      budget(10_000),
    );
    expect(await editorText(editor(page))).toBe(edited);
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => files.text(HOME, "prompts/renamed.prompt.md"), edited, budget(10_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "a file is moved into a folder made on the way, and the open file follows it",
  async () => {
    const { page, files } = await openConfiguration();
    await openReview(page);
    await menu(page, REVIEW, "Move to…");
    const dialog = page.locator("dialog.fb-move-dialog");
    await dialog.locator('button[aria-label="New folder"]').click();
    await page.keyboard.type("team");
    await page.keyboard.press("Enter");
    await dialog.locator(".fb-move-target", { hasText: "team" }).waitFor();
    await dialog.locator('button:has-text("Move here")').click();
    await until(async () => files.text(HOME, "prompts/team/look-over.prompt.md"), source, budget(10_000));
    expect(files.text(HOME, "prompts/look-over.prompt.md")).toBeUndefined();
    await configRow(page, "default/prompts/team/look-over.prompt.md").waitFor();
    expect(await editorText(editor(page))).toBe(source);
  },
  60_000,
);

test.skipIf(!usable)(
  "a move to another place says what it leaves naming nothing, and moves only when told to",
  async () => {
    const { page, files } = await openConfiguration();
    files.references([
      {
        holder: "file",
        where: "workflow-templates/feature.workflow.yaml",
        value: "look-over",
        rewritten: "look-over",
      },
    ]);
    await configRow(page, "default").click();
    await configRow(page, "default/prompts").click();
    const question = page.locator("dialog.move-references-dialog");
    const moveToWorkspace = async (): Promise<void> => {
      await menu(page, REVIEW, "Cut");
      await menu(page, "team", "Paste");
      await question.waitFor();
    };

    await moveToWorkspace();
    expect(await question.locator("li").allInnerTexts()).toEqual([
      "workflow-templates/feature.workflow.yaml: look-over",
    ]);
    expect(await question.getByRole("button", { name: "Move and rewrite" }).count()).toBe(0);
    await question.getByRole("button", { name: "Cancel" }).click();
    await question.waitFor({ state: "detached" });
    expect(files.text(HOME, "prompts/look-over.prompt.md")).toBe(source);
    expect(files.text(TEAM, "look-over.prompt.md")).toBeUndefined();

    await moveToWorkspace();
    await question.getByRole("button", { name: "Move anyway" }).click();
    await until(async () => files.text(TEAM, "look-over.prompt.md"), source, budget(10_000));
    expect(files.text(HOME, "prompts/look-over.prompt.md")).toBeUndefined();
  },
  60_000,
);

test.skipIf(!usable)(
  "the file tree is put away and brought back as it was, by mouse and by key, and stays so over a reload",
  async () => {
    const { page } = await openConfiguration();
    await openReview(page);
    const tree = page.locator(".configuration-tree");
    const editorWidth = async (): Promise<number> =>
      (await page.locator(".configuration-editor").boundingBox())?.width ?? 0;
    const before = await editorWidth();
    await page.getByRole("button", { name: "Hide the configuration files" }).click();
    await tree.waitFor({ state: "hidden", timeout: budget(5_000) });
    expect(await editorWidth()).toBeGreaterThan(before + 200);

    // The hidden browser's keys reach nothing; the rail's brings it back, its folders still open.
    await page.keyboard.press("Control+Space");
    await page.keyboard.press("a");
    await page.keyboard.press("l");
    await configRow(page, REVIEW).waitFor({ timeout: budget(5_000) });

    await page.getByRole("button", { name: "Hide the configuration files" }).click();
    await page.reload();
    await page
      .getByRole("button", { name: "Show the configuration files" })
      .waitFor({ timeout: budget(15_000) });
    expect(await tree.isVisible()).toBe(false);
  },
  60_000,
);

test.skipIf(!usable)(
  "the file tree is sized by its edge, kept while it is hidden and over a reload",
  async () => {
    const { page } = await openConfiguration();
    const width = async (): Promise<number> =>
      Math.round((await page.locator(".configuration-tree").boundingBox())?.width ?? 0);
    const handle = page.locator(".configuration-panes > .resize-edge");
    await until(width, 280, budget(5_000));
    const at = await handle.boundingBox();
    if (at === null) throw new Error("the tree has no edge");
    await page.mouse.move(at.x + at.width / 2, at.y + 50);
    await page.mouse.down();
    // Held at the editor's minimum, and at the tree's.
    await page.mouse.move(at.x + 900, at.y + 50, { steps: 4 });
    await until(
      async () => Math.round((await page.locator(".configuration-editor").boundingBox())?.width ?? 0),
      400,
      budget(5_000),
    );
    await page.mouse.move(at.x - 250, at.y + 50, { steps: 4 });
    await until(width, 200, budget(5_000));
    await page.mouse.up();
    await handle.press("ArrowRight");
    await until(width, 216, budget(5_000));

    await page.getByRole("button", { name: "Hide the configuration files" }).click();
    expect(await handle.count()).toBe(0);
    await page.getByRole("button", { name: "Show the configuration files" }).click();
    await until(width, 216, budget(5_000));
    await page.reload();
    await configRow(page, "default").waitFor({ timeout: budget(15_000) });
    await until(width, 216, budget(5_000));

    // Above the editor on a narrow window: no edge to drag.
    await page.setViewportSize({ width: 600, height: 700 });
    await handle.waitFor({ state: "hidden", timeout: budget(5_000) });
  },
  60_000,
);
