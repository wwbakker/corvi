import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type Browser } from "playwright";

import { ChangeId } from "@corvi/contracts/changes";
import { makeCorviClient } from "@corvi/client";
import {
  budget,
  checkoutsOf,
  closePages,
  openBrowser,
  runSh,
  startTestServer,
  stopTestServer,
  testTempDir,
  waitFor,
  withPage,
} from "../helpers.ts";

/**
 * A change's Workflow tab, driven as the user does: the toolbox shows a step before it is used and
 * adds one only when it is dropped on the canvas, Delete removes what is selected after asking, a
 * step saves to the catalogue, and the header's icon buttons disable and enable the workflow — each
 * edit landing in the change's own `workflow.yaml`, which the server is asked for afterwards.
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

const CHANGE = "WF-PAGE";
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

const stepIds = async (): Promise<readonly string[]> =>
  ((await makeCorviClient({ baseUrl: url }).workflow.read(ChangeId.make(CHANGE))).workflow?.steps ?? []).map(
    (step) => step.id,
  );

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("workflow-page");
  ({ server, url } = await startTestServer(tmp));
  const repo = join(tmp, "repo");
  await runSh(["git", "init", "-b", "main", repo]);
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: CHANGE,
      title: "Workflow page",
      state: "Implementation",
      checkouts: checkoutsOf([repo]),
      workflow: "feature",
    }),
  });
  expect(created.ok).toBe(true);
}, budget(120_000));

afterAll(async () => {
  if (!usable) return;
  await closePages(browser, "workflow-page");
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test.skipIf(!usable)(
  "the toolbox previews a step on click, adds it on drop, and Delete removes the selection after asking",
  async () => {
    await withPage(browser, async (page) => {
      // Every delete asks: the first question is declined, the rest accepted.
      const asked: string[] = [];
      page.on("dialog", (dialog) => {
        asked.push(dialog.message());
        void (asked.length === 1 ? dialog.dismiss() : dialog.accept());
      });
      await page.goto(`${url}/changes/${CHANGE}/workflow`);
      await page.waitForSelector(".workflow-page .workflow-node.current");
      const nodes = page.locator(".workflow-page .workflow-node");
      expect(await nodes.count()).toBe(3);

      // The empty step leads the toolbox; a click shows it, read-only, and adds nothing.
      const tools = page.locator(".workflow-toolbox .workflow-tool .label");
      expect(await tools.first().textContent()).toBe("New");
      await page.locator(".workflow-tool", { hasText: "Agent review" }).click();
      const preview = page.locator(".workflow-inspector .workflow-tool-preview");
      await preview.waitFor();
      expect(await preview.locator("h4").textContent()).toBe("Agent review");
      expect(await preview.locator("textarea").isDisabled()).toBe(true);
      expect(await preview.locator("textarea").inputValue()).toContain("subagent");
      if (process.env.CORVI_WORKFLOW_SHOTS)
        await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "preview.png") });
      expect(await nodes.count()).toBe(3);
      expect(await stepIds()).toEqual(["plan", "implement", "review"]);

      // Dropping it on the canvas adds a copy, selected for editing.
      await page
        .locator(".workflow-tool", { hasText: "New" })
        .dragTo(page.locator(".workflow-page .react-flow__pane"), { targetPosition: { x: 420, y: 120 } });
      await waitFor("the dropped step to be saved", async () => (await stepIds()).includes("new"));
      await page.locator('.workflow-node[data-step="new"].selected').waitFor();
      if (process.env.CORVI_WORKFLOW_SHOTS)
        await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "dropped.png") });

      // Delete asks first: declined, the step stays; accepted, it goes. The inspector's bin does too.
      await page.locator('.workflow-node[data-step="new"]').click();
      await page.keyboard.press("Delete");
      await waitFor("the question", async () => asked.length === 1);
      expect(asked[0]).toBe('Delete the step "New"?');
      expect(await stepIds()).toContain("new");
      await page.keyboard.press("Delete");
      await waitFor("the deleted step to be gone", async () => !(await stepIds()).includes("new"));
      await page.locator('.workflow-node[data-step="review"]').click();
      await page.locator('.workflow-inspector button[aria-label="Delete step"]').click();
      await waitFor("the review step to be gone", async () => !(await stepIds()).includes("review"));

      // The step the workflow is at stays, and says why.
      await page.locator('.workflow-node[data-step="plan"]').click();
      expect(await page.locator('.workflow-inspector button[aria-label="Delete step"]').isDisabled()).toBe(
        true,
      );
      await page.keyboard.press("Delete");
      await page.locator(".workflow-refusal").waitFor();
      expect(await stepIds()).toEqual(["plan", "implement"]);

      // A step saves to the catalogue from its menu, and the toolbox offers it straight away.
      await page.locator('.workflow-node[data-step="implement"]').click({ button: "right" });
      await page.locator(".workflow-menu button", { hasText: "Save to catalogue…" }).click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator("input").fill("my-implement");
      await dialog.locator("button", { hasText: "Save" }).click();
      await page.locator(".workflow-tool", { hasText: "Implement" }).nth(1).waitFor();
      expect(await page.locator(".workflow-page .notice").textContent()).toBe("saved as global:my-implement");
      // The step remembers the file it was saved as, so a template saved later points to it.
      await waitFor(
        "the step to remember its step file",
        async () =>
          (await makeCorviClient({ baseUrl: url }).workflow.read(ChangeId.make(CHANGE))).workflow?.steps.find(
            (step) => step.id === "implement",
          )?.step === "my-implement",
      );

      // The title row's step button hands the workflow to the agent first: the `workflow` action.
      await page.locator("button.workflow-step").click();
      expect(await page.locator(".menu-items button").first().textContent()).toBe("Follow the workflow");
      if (process.env.CORVI_WORKFLOW_SHOTS)
        await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "step-menu.png") });
      await page.keyboard.press("Escape");

      // No finishing from here (that is the step button's); the switch disables and enables.
      expect(await page.locator(".workflow-header button", { hasText: "Finish" }).count()).toBe(0);
      await page.locator('.workflow-header button[aria-label="Disable"]').click();
      await page.locator('.workflow-header button[aria-label="Enable"]').waitFor();
      if (process.env.CORVI_WORKFLOW_SHOTS)
        await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "disabled.png") });
      await page.locator('.workflow-header button[aria-label="Enable"]').click();
      await page.locator('.workflow-header button[aria-label="Disable"]').waitFor();
    });
  },
  budget(90_000),
);

test.skipIf(!usable)(
  "the shipped steps are the user's global files; Show built-ins copies one back",
  async () => {
    await withPage(browser, async (page) => {
      page.on("dialog", (dialog) => void dialog.accept());
      await page.goto(`${url}/workflow-steps`);
      const global = page
        .locator(".workflow-steps-page .widget")
        .filter({ has: page.locator("h3", { hasText: /^Global/ }) });
      await global.locator(".file-row", { hasText: "Human review" }).waitFor();
      expect(await page.locator(".widget.builtins").count()).toBe(0);

      // Deleted from global, it is gone — until it is copied back from the built-ins.
      await global
        .locator(".file-row", { hasText: "Human review" })
        .locator("button", { hasText: "Delete" })
        .click();
      await waitFor(
        "the copy to be deleted",
        async () => (await global.locator(".file-row", { hasText: "Human review" }).count()) === 0,
      );
      await page.locator("header label.check", { hasText: "Show built-ins" }).click();
      const shipped = page.locator(".widget.builtins .file-row", { hasText: "Human review" });
      await shipped.locator("button", { hasText: "Copy to global" }).click();
      await global.locator(".file-row", { hasText: "Human review" }).waitFor();
      expect(await shipped.textContent()).toContain("in global");
      if (process.env.CORVI_WORKFLOW_SHOTS)
        await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "builtins.png") });
    });
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "a template's step that points to a step file is read-only on the canvas until it is copied",
  async () => {
    await withPage(browser, async (page) => {
      await page.goto(`${url}/workflow-templates`);
      const global = page
        .locator(".workflow-templates-page .widget")
        .filter({ has: page.locator("h3", { hasText: /^Global/ }) });
      const feature = global.locator(".file-row", { hasText: "Feature" });
      await feature.locator("button", { hasText: "Edit" }).click();
      await page.locator('.workflow-node[data-step="review"]').click();
      const inspector = page.locator(".workflow-inspector");
      await inspector.locator(".workflow-reference", { hasText: "agent-review" }).waitFor();
      // Its content is the step file's: the shipped instructions, not editable here.
      expect(await inspector.getByLabel("step instructions").isDisabled()).toBe(true);
      expect(await inspector.getByLabel("step instructions").inputValue()).toContain("fresh eyes");
      expect(await inspector.getByLabel("step id").isDisabled()).toBe(false);
      if (process.env.CORVI_WORKFLOW_SHOTS)
        await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "template-reference.png") });

      // Edit step file opens the file itself, where the template reads it.
      await inspector.locator("button", { hasText: "Edit step file" }).click();
      const dialog = page.locator("dialog.workflow-step-file-dialog");
      expect(await dialog.getByLabel("workflow step file").inputValue()).toContain("label: Agent review");
      await dialog.locator("button", { hasText: "Cancel" }).click();

      // A copy is the template's own: editable, and written out in full in the YAML.
      await inspector.locator("button", { hasText: "Make a copy" }).click();
      await waitFor(
        "the copy to be editable",
        async () => !(await inspector.getByLabel("step instructions").isDisabled()),
      );
      expect(await inspector.locator(".workflow-reference").count()).toBe(0);
      await page.locator("header button", { hasText: "YAML" }).click();
      const yaml = await page.locator(".action-editor").textContent();
      expect(yaml).toContain("step: plan");
      expect(yaml).not.toContain("step: agent-review");
      expect(yaml).toContain("fresh eyes");

      // The copy is marked as one; saved to the catalogue, it points to the file it became.
      await page.locator("header button", { hasText: "Graph" }).click();
      const review = page.locator('.workflow-node[data-step="review"]');
      expect(await review.locator(".tag.copy").count()).toBe(1);
      await review.click({ button: "right" });
      await page.locator(".workflow-menu button", { hasText: "Save to catalogue…" }).click();
      const saveAs = page.locator("dialog[open]");
      // Its own id names a step file the template already reads: saving over it is refused.
      await saveAs.locator("input").fill("agent-review");
      await saveAs.locator("button", { hasText: "Save" }).click();
      await saveAs.locator(".error", { hasText: 'a workflow step "agent-review" already exists' }).waitFor();
      await saveAs.locator("input").fill("my-review");
      await saveAs.locator("button", { hasText: "Save" }).click();
      await review.locator(".tag", { hasText: "my-review" }).waitFor();
      expect(await review.locator(".tag.copy").count()).toBe(0);
      if (process.env.CORVI_WORKFLOW_SHOTS)
        await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "template-saved-copy.png") });
      await page.locator("header button", { hasText: "YAML" }).click();
      const saved = await page.locator(".action-editor").textContent();
      expect(saved).toContain("step: my-review");
      expect(saved).not.toContain("fresh eyes");

      // A toolbox step dropped into a template is a reference to its file, not a copy.
      await page.locator("header button", { hasText: "Graph" }).click();
      await page
        .locator(".workflow-tool", { hasText: "Human review" })
        .dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 420, y: 120 } });
      await page
        .locator('.workflow-node[data-step="human-review"] .tag', { hasText: "human-review" })
        .waitFor();
      await page.locator("header button", { hasText: "YAML" }).click();
      expect(await page.locator(".action-editor").textContent()).toContain("step: human-review");
    });
  },
  budget(60_000),
);
