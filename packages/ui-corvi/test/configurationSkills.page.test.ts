import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import { budget, until } from "@corvi/test-support/wait";
import { editorLoaded, editorText } from "./page/editor.ts";
import { fakeConfigFiles, type FakeConfigFiles } from "./page/configFiles.ts";
import { configRow } from "./page/configuration.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * Skills in the Configuration view: a skill's folder is one item with the skill's icon that opens
 * its `SKILL.md`, and is marked when it does not read; New makes a skill's folder with its
 * `SKILL.md`; "Import skill…" lists what can be copied in, by the folder it is in, with a name the
 * folder has already marked, and opens the first copy. The routes are the server's
 * (`apps/server/test/skillsRoutes.test.ts`).
 */
const { usable, open } = await usePageHarness("configuration-skills");

const HOME = { workspace: "default" } as const;
const skillText = (name: string, description = `What ${name} does.`): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nDo ${name}.\n`;

const configFiles = (): FakeConfigFiles =>
  fakeConfigFiles({
    workspaces: {
      default: [
        ["skills/review/SKILL.md", skillText("review")],
        ["skills/review/notes.prompt.md", "---\nlabel: The skill's own\n---\n"],
        ["skills/misnamed/SKILL.md", skillText("other")],
        ["prompts/look-over.prompt.md", "---\nlabel: Look over\n---\nLook.\n"],
      ],
    },
    importable: [
      {
        folder: "/home/u/.claude/skills",
        folderLabel: "~/.claude/skills",
        name: "summarize",
        files: { "SKILL.md": skillText("summarize"), "helper.sh": "echo hi\n" },
      },
      {
        folder: "/home/u/.claude/skills",
        folderLabel: "~/.claude/skills",
        name: "review",
        files: { "SKILL.md": skillText("review", "Claude's.") },
      },
      {
        folder: "/home/u/.pi/agent/skills",
        folderLabel: "~/.pi/agent/skills",
        name: "explain",
        files: { "SKILL.md": skillText("explain") },
      },
    ],
  });

const WORKSPACES = {
  workspaces: [{ id: "default", name: "Default workspace" }],
  platform: "linux",
} as WorkspacesResponseDto;

const openConfiguration = async (files: FakeConfigFiles = configFiles()): Promise<Page> => {
  const page = await open("/configuration", {
    answers: { "/api/workspaces": WORKSPACES },
    handle: files.handle,
  });
  await configRow(page, "default").waitFor();
  await configRow(page, "default").click();
  await configRow(page, "default/skills").click();
  await configRow(page, "default/skills/review").waitFor();
  return page;
};

const editorOf = (page: Page): Locator => page.locator(".configuration-editor .md-editor");

const menu = async (page: Page, path: string, item: string): Promise<void> => {
  await configRow(page, path).click({ button: "right" });
  await page.locator('[role="menu"] [role="menuitem"]', { hasText: item }).click();
};

test.skipIf(!usable)(
  "a skill's folder is one item with the skill's icon, and opening it opens its SKILL.md",
  async () => {
    const page = await openConfiguration();
    const review = configRow(page, "default/skills/review");
    expect(await review.locator("[title='skill'], svg title").count()).toBeGreaterThan(0);
    // One that does not read is marked with why.
    const misnamed = configRow(page, "default/skills/misnamed");
    expect(await misnamed.getAttribute("title")).toContain("is not the folder's name");
    await review.click();
    await editorLoaded(editorOf(page));
    expect(await editorText(editorOf(page))).toBe(skillText("review"));
    // The skill's files are its own: the folder still opens to show them, as plain files.
    await configRow(page, "default/skills/review/notes.prompt.md").waitFor({ timeout: budget(10_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "New skill makes a folder of the name typed with its SKILL.md, and opens it",
  async () => {
    const files = configFiles();
    const page = await openConfiguration(files);
    await menu(page, "default/skills", "New skill");
    const field = page.locator(".configuration-tree .fb-name-field input");
    await field.fill("triage");
    await field.press("Enter");
    await until(async () => files.text(HOME, "skills/triage/SKILL.md") !== undefined, true, budget(10_000));
    expect(files.text(HOME, "skills/triage/SKILL.md")).toContain("name: triage\n");
    await editorLoaded(editorOf(page));
    expect(await editorText(editorOf(page))).toContain("name: triage\n");
  },
  60_000,
);

test.skipIf(!usable)(
  "Import skill… lists what can be copied in by folder, marks a name already there, and opens the first copy",
  async () => {
    const files = configFiles();
    const page = await openConfiguration(files);
    await menu(page, "default/skills", "Import skill…");
    const dialog = page.locator("dialog.import-skills-dialog");
    await dialog.waitFor();
    await dialog.locator("legend", { hasText: "~/.claude/skills" }).waitFor();
    expect(await dialog.locator("legend").allTextContents()).toEqual([
      "~/.claude/skills",
      "~/.pi/agent/skills",
    ]);
    const option = (name: string): Locator => dialog.locator("li label", { hasText: name });
    // The folder has a review already: shown, not offered.
    expect(await option("review").locator("input").isDisabled()).toBe(true);
    expect(await option("review").innerText()).toContain("already here");
    await option("summarize").locator("input").check();
    await option("explain").locator("input").check();
    await dialog.locator("button", { hasText: "Import 2" }).click();
    await until(async () => files.text(HOME, "skills/summarize/helper.sh"), "echo hi\n", budget(10_000));
    expect(files.text(HOME, "skills/explain/SKILL.md")).toBe(skillText("explain"));
    await until(() => dialog.count(), 0, budget(10_000));
    await editorLoaded(editorOf(page));
    expect(await editorText(editorOf(page))).toBe(skillText("summarize"));
    await configRow(page, "default/skills/summarize").waitFor({ timeout: budget(10_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "inside a skill neither New nor Import skill… is offered: its files are the skill's",
  async () => {
    const page = await openConfiguration();
    await configRow(page, "default/skills/review").click({ button: "right" });
    await page.locator('[role="menu"]').waitFor();
    const items = await page.locator('[role="menu"] [role="menuitem"]').allTextContents();
    expect(items.some((item) => /^New (skill|prompt|script)|Import skill/.test(item))).toBe(false);
  },
  60_000,
);
