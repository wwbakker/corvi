import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { budget } from "@corvi/test-support/wait";
import { fillEditor } from "./page/editor.ts";
import { fakeFileStore } from "./page/files.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The Workflows page: the sidebar's one entry for the workflow templates and the workflow steps,
 * a tab each. The tab is in the URL, the two pages it replaced keep their URLs, and changing tabs
 * with an unsaved edit asks first, as leaving the page does. What each list does with its files is
 * the shared file page's (`fieldForm.page.test.ts`, `workflow.page.test.ts`).
 */
const { usable, open } = await usePageHarness("workflows");

const TEMPLATE = "label: Feature\nstart: plan\nsteps: [{ id: plan, step: plan }]\nedges: []\n";
const STEP = "---\nlabel: Plan\nkind: agent\n---\nWork out the approach.\n";

/** The fake's template and step files, each at its own route. */
const workflowFiles = (): FakeHandler => {
  const templates = fakeFileStore("/api/workflow-templates/files", "workflow-templates", [
    { scope: "global", id: "feature", text: TEMPLATE },
  ]);
  const steps = fakeFileStore("/api/workflow-steps/files", "workflow-steps", [
    { scope: "global", id: "plan", text: STEP },
  ]);
  return (request) => templates.handle(request) ?? steps.handle(request);
};

const pathOf = (page: Page): string => new URL(page.url()).pathname;

test.skipIf(!usable)(
  "one sidebar entry opens the templates, and the Steps tab the steps, each at its own URL",
  async () => {
    const page = await open("/", { handle: workflowFiles() });
    // The label, not the entry: the icon's title is text too.
    const labels = page.locator(".sidebar .entry > .label", { hasText: /^Workflow/ });
    await labels.first().waitFor({ timeout: budget(10_000) });
    expect(await labels.allTextContents()).toEqual(["Workflows"]);

    await labels.click();
    await page.locator(".workflow-templates-page .file-row", { hasText: "feature.yaml" }).waitFor();
    expect(pathOf(page)).toBe("/workflows/templates");
    expect(await page.locator(".sidebar .entry.current > .label").allTextContents()).toEqual(["Workflows"]);

    await page.locator(".workflows-tabs .tab", { hasText: "Steps" }).click();
    await page.locator(".workflow-steps-page .file-row", { hasText: "plan.md" }).waitFor();
    expect(pathOf(page)).toBe("/workflows/steps");
    expect(await page.locator(".workflows-tabs .tab.current").textContent()).toBe("Steps");
    // Still the one entry, current on either tab.
    expect(await page.locator(".sidebar .entry.current > .label").allTextContents()).toEqual(["Workflows"]);
  },
  60_000,
);

test.skipIf(!usable)(
  "a file's editor ends inside the window, so the page around it does not scroll",
  async () => {
    const page = await open("/workflows/steps", { handle: workflowFiles() });
    await page.locator(".file-row", { hasText: "plan.md" }).locator("button", { hasText: "Edit" }).click();
    await page.locator(".action-editor").waitFor();
    const height = page.viewportSize()!.height;
    for (const width of [1280, 700]) {
      await page.setViewportSize({ width, height });
      const editor = (await page.locator(".action-editor").boundingBox())!;
      expect(editor.y + editor.height).toBeLessThanOrEqual(height);
      const past = await page
        .locator(".content")
        .evaluate((content) => [
          content.scrollHeight - content.clientHeight,
          content.scrollWidth - content.clientWidth,
        ]);
      expect(past).toEqual([0, 0]);
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "the two pages' old URLs open their tab, and the address bar then names it",
  async () => {
    const steps = await open("/workflow-steps", { handle: workflowFiles() });
    await steps.locator(".workflow-steps-page .file-row", { hasText: "plan.md" }).waitFor();
    expect(pathOf(steps)).toBe("/workflows/steps");

    const bare = await open("/workflows", { handle: workflowFiles() });
    await bare.locator(".workflow-templates-page .file-row", { hasText: "feature.yaml" }).waitFor();
    expect(pathOf(bare)).toBe("/workflows/templates");

    const templates = await open("/workflow-templates", { handle: workflowFiles() });
    await templates.locator(".workflow-templates-page .file-row", { hasText: "feature.yaml" }).waitFor();
    expect(pathOf(templates)).toBe("/workflows/templates");
  },
  60_000,
);

test.skipIf(!usable)(
  "Back from an unsaved step asks first, and Stay keeps the edit on the Steps tab's URL",
  async () => {
    const page = await open("/workflows/templates", { handle: workflowFiles() });
    await page.locator(".workflow-templates-page .file-row", { hasText: "feature.yaml" }).waitFor();
    await page.locator(".workflows-tabs .tab", { hasText: "Steps" }).click();
    await page
      .locator(".workflow-steps-page .file-row", { hasText: "plan.md" })
      .getByRole("button", { name: "Edit" })
      .click();
    await page.waitForSelector(".workflow-steps-page.editing");
    // An open file is the whole page: the tabs come back when it is closed.
    expect(await page.locator(".workflows-tabs").count()).toBe(0);
    await page.getByRole("button", { name: "Text", exact: true }).click();
    await fillEditor(page.locator(".action-editor > .md-editor"), "---\nlabel: Plan it\n---\nChanged.\n");
    // Save turns on once the page counts the draft as unsaved, which is when the guard holds.
    await page.locator(".page button.create:enabled", { hasText: "Save" }).waitFor();

    // Back moves the address bar before the page hears of it: the guard puts its own tab's URL
    // back while it asks.
    await page.goBack();
    const prompt = page.locator("dialog", { hasText: "Unsaved changes to plan.md" });
    await prompt.waitFor({ timeout: budget(5_000) });
    expect(pathOf(page)).toBe("/workflows/steps");
    await prompt.getByRole("button", { name: "Stay" }).click();
    await prompt.waitFor({ state: "detached" });
    expect(pathOf(page)).toBe("/workflows/steps");
    await page.waitForSelector(".workflow-steps-page.editing");
  },
  60_000,
);
