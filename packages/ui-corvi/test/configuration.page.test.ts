import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import { budget, until } from "@corvi/test-support/wait";
import { editorLoaded, editorText, fillEditor } from "./page/editor.ts";
import { fakeConfigFiles, freshGlobal, type FakeConfigFiles } from "./page/configFiles.ts";
import { configRow, openConfigFile } from "./page/configuration.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeRequest } from "./page/server.ts";

/**
 * The Configuration view through the page: one tree with Global and each workspace a folder at its
 * top, a typed file opening in its type's editor with the fields documented beside it, a file that
 * does not read marked with why, turning a file off and on from its row, a new file from its type's
 * starter, a rename that other files name asking whether to rewrite them, a copy to another
 * workspace, a delete, and the question before leaving with unsaved edits. The routes behind it —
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
const REVIEW = "Global/actions/look-over.prompt.md";

const subagent = "---\nlabel: Mine\nharness: pi\n---\nReview {prompt}\n";

/** A fresh install's Global with `look-over.prompt.md` and a subagent profile, and a workspace with
 * a file of its own. */
const configFiles = (): FakeConfigFiles =>
  fakeConfigFiles({
    global: [
      ...freshGlobal(),
      ["actions/look-over.prompt.md", source],
      ["subagents/mine.subagent.md", subagent],
    ],
    workspaces: {
      default: [
        ["tools/setup.script.md", "---\nlabel: Set up\ntarget: new\n---\nbun install\n"],
        ["actions/run.script.md", "---\nlabel: Run\ntarget: new\n---\nbun run\n"],
      ],
    },
  });

const openConfiguration = async (
  files: FakeConfigFiles = configFiles(),
): Promise<{ page: Page; files: FakeConfigFiles }> => {
  const page = await open("/configuration", { handle: files.handle });
  await configRow(page, "Global").waitFor();
  return { page, files };
};

const editor = (page: Page): Locator => page.locator(".configuration-editor .md-editor");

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
  "Global and each workspace are folders of one tree, and a file opens in its type's editor",
  async () => {
    const { page } = await openConfiguration();
    // The workspace by its name and Global, in the tree's order, then Global's five folders: no
    // other folder is Global's.
    await configRow(page, "Global").click();
    await configRow(page, "Global/actions").waitFor();
    expect((await configRow(page, "default").innerText()).trim()).toBe("Default workspace");
    expect(
      await page
        .locator(".configuration-tree .fb-tree [role='treeitem']")
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-path"))),
    ).toEqual([
      "default",
      "Global",
      "Global/actions",
      "Global/harnesses",
      "Global/subagents",
      "Global/workflow-steps",
      "Global/workflow-templates",
    ]);

    // An action, by its extension: the Markdown source with the action's fields documented.
    await openReview(page);
    expect(await editorText(editor(page))).toBe(source);
    const fields = await page.locator(".action-docs .field h4 code").allTextContents();
    for (const name of ["label", "target", "phases", "enabled", "body"]) expect(fields).toContain(name);
    for (const control of ["Hide docs", "Cancel", "Save", "Delete"]) {
      await page.getByRole("button", { name: control }).waitFor();
    }

    // A subagent profile: its own fields.
    await openConfigFile(page, "Global/subagents/mine.subagent.md");
    await page.locator(".action-docs .field h4 code", { hasText: "harness" }).first().waitFor();

    // A workflow template: on the canvas, its steps as nodes.
    await openConfigFile(page, "Global/workflow-templates/feature.workflow.yaml");
    await page
      .locator(".configuration-editor .workflow-node")
      .first()
      .waitFor({ timeout: budget(10_000) });

    // A workspace's file, wherever it is in its folder.
    await openConfigFile(page, "default/tools/setup.script.md");
    await editorLoaded(editor(page));
    expect(await editorText(editor(page))).toContain("bun install");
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
    await until(async () => files.text("global", "actions/look-over.prompt.md"), typed, budget(10_000));
    expect(requests("PUT", "/api/files/save").at(-1)?.body).toMatchObject({
      root: { _tag: "global" },
      file: "actions/look-over.prompt.md",
      text: typed,
    });
    expect(
      (requests("PUT", "/api/files/save").at(-1)?.body as { baseRevision?: string }).baseRevision,
    ).toBeDefined();

    // A file is a file: what does not read is saved all the same, and its row says why.
    await fillEditor(editor(page), "no frontmatter at all");
    await page.getByRole("button", { name: "Save" }).click();
    await until(
      async () => files.text("global", "actions/look-over.prompt.md"),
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
    const prompt = page.locator("dialog", { hasText: "Unsaved changes to actions/look-over.prompt.md" });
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
    expect(files.text("global", "actions/look-over.prompt.md")).toBe(guarded);
  },
  60_000,
);

test.skipIf(!usable)(
  "a row's menu turns a file off and on again, rewriting only its enabled field",
  async () => {
    const { page, files } = await openConfiguration();
    await configRow(page, "Global").click();
    await configRow(page, "Global/actions").click();
    await configRow(page, REVIEW).waitFor();
    await menu(page, REVIEW, "Turn off");
    await until(
      async () => files.text("global", "actions/look-over.prompt.md")?.includes("enabled: false"),
      true,
      budget(10_000),
    );
    await until(
      async () => (await configRow(page, REVIEW).getAttribute("class"))?.includes("fb-dimmed") ?? false,
      true,
      budget(10_000),
    );
    await menu(page, REVIEW, "Turn on");
    await until(async () => files.text("global", "actions/look-over.prompt.md"), source, budget(10_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "New offers each type's starter in a folder, and the file lands there",
  async () => {
    const { page, files } = await openConfiguration();
    await configRow(page, "Global").click();
    await menu(page, "Global/subagents", "New subagent profile");
    const field = page.locator(".configuration-tree .fb-name-field input");
    await field.fill("checker.subagent.md");
    await field.press("Enter");
    await until(
      async () => files.text("global", "subagents/checker.subagent.md") !== undefined,
      true,
      budget(10_000),
    );
    expect(files.text("global", "subagents/checker.subagent.md")).toContain("harness: pi");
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
    await configRow(page, "Global").click();
    await configRow(page, "Global/actions").click();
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
      { from: "actions/look-over.prompt.md", to: "actions/looked-over.prompt.md", rewrite: true },
    ]);
    await page.locator(".configuration-page .summary", { hasText: "1 reference rewritten" }).waitFor();

    // Leaving them moves all the same, and says so to the server.
    await menu(page, "Global/actions/looked-over.prompt.md", "Rename");
    await field.fill("again.prompt.md");
    await field.press("Enter");
    await question.getByRole("button", { name: "Move, leave them" }).click();
    await until(async () => files.moves().length, 2, budget(10_000));
    expect(files.moves()[1]).toEqual({
      from: "actions/looked-over.prompt.md",
      to: "actions/again.prompt.md",
      rewrite: false,
    });
  },
  60_000,
);

test.skipIf(!usable)(
  "a file is copied to another workspace from its row, and deleted from its editor",
  async () => {
    const { page, files } = await openConfiguration();
    await configRow(page, "Global").click();
    await configRow(page, "Global/actions").click();
    // Out of Global, a file leaves its type's folder behind; into Global, it goes in its type's.
    await menu(page, REVIEW, "Copy to Default workspace");
    await until(
      async () => files.text({ workspace: "default" }, "look-over.prompt.md"),
      source,
      budget(10_000),
    );
    await configRow(page, "default").click();
    await configRow(page, "default/tools").click();
    await menu(page, "default/tools/setup.script.md", "Copy to Global");
    await until(
      async () => files.text("global", "actions/tools/setup.script.md")?.includes("bun install"),
      true,
      budget(10_000),
    );
    // A workspace's folder named like the type's is that folder in Global, not one inside it.
    await configRow(page, "default/actions").click();
    await menu(page, "default/actions/run.script.md", "Copy to Global");
    await until(
      async () => files.text("global", "actions/run.script.md")?.includes("bun run"),
      true,
      budget(10_000),
    );

    page.on("dialog", (dialog) => void dialog.accept());
    await openReview(page);
    await page.getByRole("button", { name: "Delete" }).click();
    await until(async () => files.text("global", "actions/look-over.prompt.md"), undefined, budget(10_000));
    await page.locator(".configuration-editor .hint", { hasText: "Open a file" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a workspace's files are indexed only once its folder is opened",
  async () => {
    const { page } = await openConfiguration();
    await configRow(page, "default").waitFor();
    const indexed = (): number =>
      requests("GET", "/api/config/index").filter((request) => request.search.get("root") === "workspace")
        .length;
    await until(async () => requests("GET", "/api/config/index").length > 0, true, budget(10_000));
    expect(indexed()).toBe(0);
    await configRow(page, "default").click();
    await until(async () => indexed() > 0, true, budget(10_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "a remote workspace's files are its own server's: read once its folder is opened, and saved there",
  async () => {
    const local = configFiles();
    // The remote server's own workspace, as its file API names it.
    const remote = fakeConfigFiles({
      global: [],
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
  "Global's folders stay where they are, and a new file goes inside one",
  async () => {
    const { page } = await openConfiguration();
    await configRow(page, "Global").click();
    await configRow(page, "Global/actions").click({ button: "right" });
    const items = page.locator('[role="menu"] [role="menuitem"]');
    await items.first().waitFor();
    for (const item of ["Rename", "Delete"])
      expect(await items.filter({ hasText: item }).isDisabled()).toBe(true);
    expect(await items.filter({ hasText: "New prompt" }).isDisabled()).toBe(false);
    await page.keyboard.press("Escape");
    // Global itself takes no file of its own.
    await configRow(page, "Global").click({ button: "right" });
    await items.first().waitFor();
    expect((await items.allInnerTexts()).some((one) => one.includes("New subagent profile"))).toBe(false);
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
    expect(files.text("global", "actions/look-over.prompt.md")).toBe(source);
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
      async () => files.text("global", "actions/renamed.prompt.md") !== undefined,
      true,
      budget(10_000),
    );
    expect(await editorText(editor(page))).toBe(edited);
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => files.text("global", "actions/renamed.prompt.md"), edited, budget(10_000));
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
    await until(async () => files.text("global", "actions/team/look-over.prompt.md"), source, budget(10_000));
    expect(files.text("global", "actions/look-over.prompt.md")).toBeUndefined();
    await configRow(page, "Global/actions/team/look-over.prompt.md").waitFor();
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
    await configRow(page, "Global").click();
    await configRow(page, "Global/actions").click();
    const question = page.locator("dialog.move-references-dialog");
    const moveToWorkspace = async (): Promise<void> => {
      await menu(page, REVIEW, "Cut");
      await menu(page, "default", "Paste");
      await question.waitFor();
    };

    await moveToWorkspace();
    expect(await question.locator("li").allInnerTexts()).toEqual([
      "workflow-templates/feature.workflow.yaml: look-over",
    ]);
    expect(await question.getByRole("button", { name: "Move and rewrite" }).count()).toBe(0);
    await question.getByRole("button", { name: "Cancel" }).click();
    await question.waitFor({ state: "detached" });
    expect(files.text("global", "actions/look-over.prompt.md")).toBe(source);
    expect(files.text({ workspace: "default" }, "look-over.prompt.md")).toBeUndefined();

    await moveToWorkspace();
    await question.getByRole("button", { name: "Move anyway" }).click();
    await until(
      async () => files.text({ workspace: "default" }, "look-over.prompt.md"),
      source,
      budget(10_000),
    );
    expect(files.text("global", "actions/look-over.prompt.md")).toBeUndefined();
  },
  60_000,
);
