import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { waitFor } from "@corvi/test-support/wait";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import type { LocalStatus } from "@corvi/contracts/integrations/review";
import { change, WINDOWS } from "./page/answers.ts";
import { fakeChanges } from "./page/changes.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler, FakeRequest } from "./page/server.ts";
import { configRow, openConfigFile } from "./page/configuration.ts";
import { fakeWorkflow, type FakeWorkflow } from "./page/workflow.ts";

/**
 * A change's Workflow tab, driven as the user does: the toolbox shows a step before it is used and
 * adds one only when it is dropped on the canvas, Delete removes what is selected after asking, a
 * step saves to the catalogue, and the header's icon buttons disable and enable the workflow — each
 * edit landing in the change's own `workflow.yaml`, which the fake is asked for afterwards. The
 * Configuration view's template editor reads a step file a template points to, and says when it
 * is missing.
 *
 * The fake keeps the workflow and the workflow files (`page/workflow.ts`) under the package's own
 * rules — discovery, transitions, the revision check — so what the page writes is what a server
 * would have made of it. The routes themselves are pinned in tests/integration/app/workflow.test.ts.
 * `CORVI_WORKFLOW_SHOTS=<dir>` keeps a screenshot of each stage.
 */
const { usable, open, fake } = await usePageHarness("workflow");

const CHANGE = "WF-PAGE";

/** A page on `path` over a fresh install's workflow files, and change `CHANGE` with the shipped
 * Feature workflow attached; `prepare` changes the files before the page reads them. */
const openWorkflow = async (
  path: string,
  prepare?: (workflow: FakeWorkflow) => void,
  options: {
    readonly agentWindow?: boolean;
    /** The change is over: its workflow is a record. */
    readonly finished?: boolean;
    /** Attach this template instead of Feature, once it is written to the workspace. */
    readonly template?: { readonly id: string; readonly text: string };
    /** A test's own answer to a request, before the fakes'. */
    readonly handle?: FakeHandler;
  } = {},
): Promise<{ page: Page; workflow: FakeWorkflow }> => {
  const workflow =
    options.template === undefined
      ? fakeWorkflow(fake, CHANGE)
      : fakeWorkflow(fake, CHANGE, options.template.id, [{ scope: "workspace", ...options.template }]);
  prepare?.(workflow);
  const changes = fakeChanges([
    { id: CHANGE, title: "Workflow page", state: options.finished === true ? "Completed" : "Implementation" },
  ]);
  const page = await open(path, {
    // With `agentWindow`, the change's one window runs an agent: the workflow prompt goes into the
    // window you are on, and only an agent's takes it.
    ...(options.agentWindow === true
      ? {
          answers: {
            "/api/terminals": { [CHANGE]: [{ ...WINDOWS[0]!, icon: "agent" }] },
            [`/api/changes/${CHANGE}/terminal`]: { url: `/api/changes/${CHANGE}/terminal/socket` },
          },
        }
      : {}),
    handle: (request) => options.handle?.(request) ?? workflow.handle(request) ?? changes.handle(request),
  });
  return { page, workflow };
};

/** Copy a shipped template or step into the workspace, as Copy to does: the built-in is read-only. */
const copyBuiltin = (workflow: FakeWorkflow, kind: "templates" | "steps", id: string): void =>
  workflow[kind].write({ scope: "workspace", id, text: workflow[kind].file("builtin", id)?.text ?? "" });

const stepIds = (workflow: FakeWorkflow): readonly string[] =>
  (workflow.workflow()?.steps ?? []).map((step) => step.id);

test.skipIf(!usable)(
  "the toolbox previews a step on click, adds it on drop, and Delete removes the selection after asking",
  async () => {
    // An agent's window, so the step button's first entry can send the workflow prompt.
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}/workflow`, undefined, {
      agentWindow: true,
    });
    // Every delete asks, and so does saving over a file: the first question of each kind is
    // declined, the rest accepted.
    const asked: string[] = [];
    const overwrites: string[] = [];
    page.on("dialog", (dialog) => {
      const kind = dialog.message().startsWith("Overwrite") ? overwrites : asked;
      kind.push(dialog.message());
      void (kind.length === 1 ? dialog.dismiss() : dialog.accept());
    });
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
    expect(stepIds(workflow)).toEqual(["plan", "implement", "review"]);

    // Dropping it on the canvas adds a copy, selected for editing.
    await page
      .locator(".workflow-tool", { hasText: "New" })
      .dragTo(page.locator(".workflow-page .react-flow__pane"), { targetPosition: { x: 420, y: 120 } });
    await waitFor("the dropped step to be saved", async () => stepIds(workflow).includes("new"));
    await page.locator('.workflow-node[data-step="new"].selected').waitFor();
    if (process.env.CORVI_WORKFLOW_SHOTS)
      await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "dropped.png") });

    // Delete asks first: declined, the step stays; accepted, it goes. The inspector's bin does too.
    await page.locator('.workflow-node[data-step="new"]').click();
    await page.keyboard.press("Delete");
    await waitFor("the question", async () => asked.length === 1);
    expect(asked[0]).toBe('Delete the step "New"?');
    expect(stepIds(workflow)).toContain("new");
    await page.keyboard.press("Delete");
    await waitFor("the deleted step to be gone", async () => !stepIds(workflow).includes("new"));
    await page.locator('.workflow-node[data-step="review"]').click();
    await page.locator('.workflow-inspector button[aria-label="Delete step"]').click();
    await waitFor("the review step to be gone", async () => !stepIds(workflow).includes("review"));

    // The step the workflow is at stays, and says why.
    await page.locator('.workflow-node[data-step="plan"]').click();
    const bin = page.locator('.workflow-inspector button[aria-label="Delete step"]');
    expect(await bin.isDisabled()).toBe(true);
    expect(await bin.getAttribute("title")).toBe("the workflow is at this step: jump elsewhere first");
    await page.keyboard.press("Delete");
    await page.locator(".workflow-refusal").waitFor();
    expect(stepIds(workflow)).toEqual(["plan", "implement"]);

    // A step saves to the catalogue from its menu, and the toolbox offers it straight away.
    await page.locator('.workflow-node[data-step="implement"]').click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Save to catalogue…" }).click();
    const dialog = page.locator("dialog[open]");
    await dialog.locator("input").fill("my-implement");
    await dialog.locator("button", { hasText: "Save" }).click();
    await page.locator(".workflow-tool", { hasText: "Implement" }).nth(1).waitFor();
    expect(await page.locator(".workflow-page .notice").textContent()).toBe(
      "saved as workspace:my-implement",
    );
    // The step remembers the file it was saved as, so a template saved later points to it.
    await waitFor(
      "the step to remember its step file",
      async () => workflow.workflow()?.steps.find((step) => step.id === "implement")?.step === "my-implement",
    );

    // Saved again, the dialog lists what is already there; picking one reuses its id, and saving
    // over it asks first — declined, the dialog stays and the file is as it was; accepted, it is
    // replaced. The file is changed behind the page first, so each outcome can be told apart.
    const myImplement = (): string | undefined => workflow.steps.file("workspace", "my-implement")?.text;
    workflow.steps.write({
      scope: "workspace",
      id: "my-implement",
      text: "---\nlabel: Older\n---\nOlder.\n",
    });
    await page.locator('.workflow-node[data-step="implement"]').click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Save to catalogue…" }).click();
    const existing = dialog.locator(".workflow-save-existing button", { hasText: "my-implement" });
    await existing.waitFor();
    expect(await existing.textContent()).toBe("Older my-implement");
    // The id it offers is the step's own: the shipped "implement" is a built-in, not this
    // workspace's, so that saves plainly.
    expect(await dialog.locator("button[type=submit]").textContent()).toBe("Save");
    await existing.click();
    expect(await dialog.locator("input").inputValue()).toBe("my-implement");
    expect(await existing.getAttribute("aria-pressed")).toBe("true");
    expect(await dialog.locator('.workflow-save-existing button[aria-pressed="true"]').count()).toBe(1);
    expect(await dialog.locator(".hint.warn").textContent()).toContain("saving replaces it");
    if (process.env.CORVI_WORKFLOW_SHOTS)
      await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "save-existing.png") });

    // It saves in the change's workspace, and says so: there is no other place to pick.
    expect(await dialog.locator("select").count()).toBe(0);
    expect(await dialog.textContent()).toContain("Saved in this workspace.");

    await dialog.locator("button", { hasText: "Overwrite…" }).click();
    await waitFor("the overwrite question", async () => overwrites.length === 1);
    expect(overwrites[0]).toBe(
      'Overwrite the workflow step "Older" (my-implement) in this workspace? What it holds now is replaced, and every workflow template that points to it changes with it.',
    );
    expect(await dialog.isVisible()).toBe(true);
    expect(myImplement()).toContain("label: Older");
    await dialog.locator("button", { hasText: "Overwrite…" }).click();
    await page.locator("dialog[open]").waitFor({ state: "detached" });
    expect(overwrites.length).toBe(2);
    expect(await page.locator(".workflow-page .notice").textContent()).toBe(
      "saved as workspace:my-implement",
    );
    expect(myImplement()).toContain("label: Implement");

    // The title row's step button hands the workflow to the agent first: the `workflow` prompt, sent
    // through the prompts' route by its key.
    await page.locator("button.workflow-step").click();
    const follow = page.locator(".menu-items button").first();
    expect(await follow.textContent()).toBe("Follow the workflow");
    if (process.env.CORVI_WORKFLOW_SHOTS)
      await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "step-menu.png") });
    await follow.click();
    const sent = (): FakeRequest[] =>
      fake().requests.filter(
        (request) => request.method === "POST" && request.path === `/api/changes/${CHANGE}/prompts`,
      );
    await waitFor("the workflow prompt sent", async () => sent().length === 1);
    expect(sent()[0]?.body).toMatchObject({ key: "builtin:workflow" });

    // No finishing from here (that is the step button's); the switch disables and enables.
    expect(await page.locator(".workflow-header button", { hasText: "Finish" }).count()).toBe(0);
    await page.locator('.workflow-header button[aria-label="Disable"]').click();
    await page.locator('.workflow-header button[aria-label="Enable"]').waitFor();
    if (process.env.CORVI_WORKFLOW_SHOTS)
      await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "disabled.png") });
    await page.locator('.workflow-header button[aria-label="Enable"]').click();
    await page.locator('.workflow-header button[aria-label="Disable"]').waitFor();
  },
  90_000,
);

test.skipIf(!usable)(
  "the inspector says where the agent delegates, warns about a step that cannot, and clears it again",
  async () => {
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}/workflow`);
    const select = page.locator('select[aria-label="where the agent delegates work"]');
    await select.waitFor();
    expect(await select.inputValue()).toBe("");
    const warning = page.locator(".workflow-page", { hasText: "delegates to a Corvi subagent" });

    await select.selectOption("none");
    await waitFor("the setting to be saved", async () => workflow.workflow()?.subagents === "none");
    // The shipped review step hands its work to a Corvi subagent.
    await warning.waitFor();
    if (process.env.CORVI_WORKFLOW_SHOTS) {
      await select.evaluate((element) => element.scrollIntoView({ block: "start" }));
      await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "subagents.png") });
    }
    await select.selectOption("harness");
    await waitFor("the other value to be saved", async () => workflow.workflow()?.subagents === "harness");
    await warning.waitFor({ state: "detached" });

    // Back to saying nothing: the key is gone, not kept from before the edit.
    await select.selectOption("");
    await waitFor("the setting to be gone", async () => workflow.workflow()?.subagents === undefined);
    expect(await select.inputValue()).toBe("");
  },
  60_000,
);

test.skipIf(!usable)(
  "a template's step that points to a step file is read-only on the canvas until it is copied",
  async () => {
    const { page } = await openWorkflow("/configuration", (workflow) => {
      copyBuiltin(workflow, "templates", "feature");
      copyBuiltin(workflow, "steps", "agent-review");
    });
    await editTemplate(page, "feature");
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

    // A built-in step's file is shown read-only: it is changed by copying it to a workspace.
    await page.locator('.workflow-node[data-step="plan"]').click();
    await inspector.locator("button", { hasText: "Edit step file" }).click();
    expect(await dialog.getByLabel("workflow step file").getAttribute("readonly")).not.toBeNull();
    expect(await dialog.innerText()).toContain("builtin:plan");
    expect(await dialog.locator("button", { hasText: "Save step file" }).count()).toBe(0);
    await dialog.locator("button", { hasText: "Close" }).click();
    await page.locator('.workflow-node[data-step="review"]').click();

    // A copy is the template's own: editable, and written out in full in the YAML.
    await inspector.locator("button", { hasText: "Make a copy" }).click();
    await waitFor(
      "the copy to be editable",
      async () => !(await inspector.getByLabel("step instructions").isDisabled()),
    );
    expect(await inspector.locator(".workflow-reference").count()).toBe(0);
    await page.locator("header button", { hasText: "YAML" }).click();
    const yaml = await page.locator(".file-editor-body").textContent();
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
    // Its own id names a step file every template using it reads: saving over it asks first,
    // and declining keeps the dialog open with nothing saved.
    await saveAs.locator("input").fill("agent-review");
    const asked = new Promise<string>((resolve) =>
      page.once("dialog", (question) => {
        resolve(question.message());
        void question.dismiss();
      }),
    );
    await saveAs.locator("button", { hasText: /Save|Overwrite/ }).click();
    expect(await asked).toContain("every workflow template that points to it changes");
    expect(await saveAs.isVisible()).toBe(true);
    await saveAs.locator("input").fill("my-review");
    await saveAs.locator("button", { hasText: "Save" }).click();
    await review.locator(".tag", { hasText: "my-review" }).waitFor();
    // This copy of feature hides the built-in: the page says so, but what the editor just did
    // comes first.
    await page.locator(".editor-chrome", { hasText: "saved workflow step workspace:my-review" }).waitFor();
    expect(await review.locator(".tag.copy").count()).toBe(0);
    if (process.env.CORVI_WORKFLOW_SHOTS)
      await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, "template-saved-copy.png") });
    await page.locator("header button", { hasText: "YAML" }).click();
    const saved = await page.locator(".file-editor-body").textContent();
    expect(saved).toContain("step: my-review");
    expect(saved).not.toContain("fresh eyes");

    // A toolbox step dropped into a template is a reference to its file, not a copy.
    await page.locator("header button", { hasText: "Graph" }).click();
    await page
      .locator(".workflow-tool", { hasText: "Human review" })
      .dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 20, y: 60 } });
    await page
      .locator('.workflow-node[data-step="human-review"] .tag', { hasText: "human-review" })
      .waitFor();
    await page.locator("header button", { hasText: "YAML" }).click();
    expect(await page.locator(".file-editor-body").textContent()).toContain("step: human-review");
  },
  60_000,
);

test.skipIf(!usable)(
  "a template whose step file is missing names it, and offers no copy or save of the placeholder",
  async () => {
    const { page } = await openWorkflow("/configuration", (workflow) =>
      workflow.templates.write({
        scope: "workspace",
        id: "dangling",
        text: DANGLING,
      }),
    );
    await editTemplate(page, "dangling");
    await page.locator('.workflow-node[data-step="a"]').click();
    const inspector = page.locator(".workflow-inspector");
    await inspector
      .locator(".workflow-reference .error", { hasText: 'No workflow step "gone" here' })
      .waitFor();
    expect(await inspector.locator("button", { hasText: "Make a copy" }).count()).toBe(0);
    expect(await inspector.locator("button", { hasText: "Edit step file" }).count()).toBe(0);
    await page.locator('.workflow-node[data-step="a"]').click({ button: "right" });
    expect(await page.locator(".workflow-menu button", { hasText: "Save to catalogue…" }).count()).toBe(0);
    expect(await page.locator(".error-banner", { hasText: 'no workflow step "gone"' }).count()).toBe(1);
  },
  60_000,
);

/** A template that points to a step file nobody has. */
const DANGLING = "label: Dangling\nsteps: [{ id: a, step: gone }]\n";

/** The shipped Feature as a block, and a step after it. */
const COMPOSED = `label: Feature and complete
start: feature
steps:
  - { id: feature, workflow: feature, position: { x: 0, y: 0 } }
  - { id: complete, label: Complete, instructions: Complete it., position: { x: 0, y: 160 } }
edges:
  - { from: feature, to: complete }
`;

const TRIAGE = `label: Triage
steps: [{ id: look, label: Look, instructions: Look. }]
edges: [{ from: look, outcome: bug }, { from: look, outcome: question }]
`;

const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.CORVI_WORKFLOW_SHOTS)
    await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, `${name}.png`) });
};

/** Open the default workspace's template `id` in the Configuration view. */
const editTemplate = (page: Page, id: string): Promise<void> =>
  openConfigFile(page, `default/${id}.workflow.yaml`);

test.skipIf(!usable)(
  "Start leads to the first step, and connecting it to another step moves the start",
  async () => {
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}/workflow`);
    const start = page.locator('.workflow-terminal[data-terminal="start"]');
    const line = (to: string): Locator =>
      page.locator(`.react-flow__edge[aria-label="Edge from __start__ to ${to}"]`);
    await start.waitFor();
    await line("plan").waitFor({ state: "attached" });
    await shot(page, "start");

    const implement = page.locator('.workflow-node[data-step="implement"]');
    await start.locator(".react-flow__handle").dragTo(implement.locator(".react-flow__handle-top"));
    await waitFor("the start to move", async () => workflow.workflow()?.start === "implement");
    await line("implement").waitFor({ state: "attached" });
    expect(await line("plan").count()).toBe(0);
    await shot(page, "start-moved");

    // There is always one start: Start cannot lead to End.
    await start
      .locator(".react-flow__handle")
      .dragTo(page.locator('.workflow-terminal[data-terminal="end"] .react-flow__handle'));
    await page.locator(".workflow-refusal", { hasText: "Start leads to a step" }).waitFor();
    expect(workflow.workflow()?.start).toBe("implement");

    // The step's menu does the same.
    await page.locator('.workflow-node[data-step="plan"]').click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Make this the start" }).click();
    await waitFor("the start to move back", async () => workflow.workflow()?.start === "plan");

    // Deleting the step it leads to moves it to the step after that one.
    page.on("dialog", (dialog) => void dialog.accept());
    await page.locator('.workflow-node[data-step="review"]').click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Jump here" }).click();
    await waitFor("the workflow to be at review", async () => workflow.workflow()?.current === "review");
    await page.locator('.workflow-node[data-step="plan"]').click();
    await page.keyboard.press("Delete");
    await waitFor("the first step to be gone", async () => !stepIds(workflow).includes("plan"));
    expect(workflow.workflow()?.start).toBe("implement");
    await line("implement").waitFor({ state: "attached" });
    await shot(page, "start-deleted");
  },
  60_000,
);

/** Click an arrow on its line, halfway. */
const clickArrow = async (page: Page, from: string, to: string): Promise<void> => {
  const middle = await page
    .locator(`.react-flow__edge[aria-label="Edge from ${from} to ${to}"] .react-flow__edge-path`)
    .evaluate((element) => {
      const path = element as unknown as SVGPathElement;
      const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
      return { x: point.x, y: point.y };
    });
  await page.mouse.click(middle.x, middle.y);
};

test.skipIf(!usable)(
  "Delete and Backspace remove the arrow that was clicked, after asking",
  async () => {
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}/workflow`);
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void (asked.length === 1 ? dialog.dismiss() : dialog.accept());
    });
    const leads = (from: string, to: string): boolean =>
      workflow.workflow()?.edges.some((edge) => edge.from === from && edge.to === to) === true;
    const title = page.locator(".workflow-inspector h4").first();
    await page.locator('.react-flow__edge[aria-label="Edge from plan to implement"]').waitFor({
      state: "attached",
    });

    await clickArrow(page, "plan", "implement");
    await waitFor("the arrow to be selected", async () => (await title.textContent()) === "Plan → Implement");
    await page.keyboard.press("Delete");
    await waitFor("the question", async () => asked.length === 1);
    expect(asked[0]).toBe("Delete the connection Plan → Implement?");
    expect(leads("plan", "implement")).toBe(true);
    // Declined, it is still selected, and the key still reaches it.
    await page.keyboard.press("Delete");
    await waitFor("the arrow to be gone", async () => !leads("plan", "implement"));

    await clickArrow(page, "implement", "review");
    await waitFor(
      "the second arrow to be selected",
      async () => (await title.textContent()) === "Implement → Agent review",
    );
    await page.keyboard.press("Backspace");
    await waitFor("the second arrow to be gone", async () => !leads("implement", "review"));
  },
  60_000,
);

test.skipIf(!usable)(
  "a template turned off stays off through an edit on the canvas",
  async () => {
    const { page, workflow } = await openWorkflow("/configuration", (files) =>
      files.templates.write({ scope: "workspace", id: "resting", text: `enabled: false\n${TRIAGE}` }),
    );
    const saved = (): string | undefined => workflow.templates.file("workspace", "resting")?.text;
    await editTemplate(page, "resting");
    // Its inline step saved to the catalogue becomes a reference: the template is still off.
    const look = page.locator('.workflow-node[data-step="look"]');
    await look.click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Save to catalogue…" }).click();
    const saveAs = page.locator("dialog[open]");
    await saveAs.locator("input").fill("look-step");
    await saveAs.locator("button", { hasText: "Save" }).click();
    await look.locator(".tag", { hasText: "look-step" }).waitFor();
    await page
      .locator(".workflow-tool", { hasText: "Plan" })
      .first()
      .dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 20, y: 320 } });
    await page.locator('.workflow-node[data-step="plan"]').waitFor();
    await page.locator("header button", { hasText: "Save" }).click();
    await waitFor("the edit to be written", async () => saved()?.includes("id: plan") === true);
    expect(saved()).toContain("enabled: false");
    expect(saved()).toContain("step: look-step");
  },
  60_000,
);

test.skipIf(!usable)(
  "a step saved to the catalogue under a bare name that finds a nested file is saved over that file",
  async () => {
    const { page, workflow } = await openWorkflow("/configuration", (files) => {
      files.templates.write({ scope: "workspace", id: "nests", text: TRIAGE });
      files.steps.write({
        scope: "workspace",
        id: "team/look-step",
        text: "---\nlabel: Older\n---\nOlder.\n",
      });
    });
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.accept();
    });
    await editTemplate(page, "nests");
    const look = page.locator('.workflow-node[data-step="look"]');
    await look.click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Save to catalogue…" }).click();
    const saveAs = page.locator("dialog[open]");
    await saveAs.locator("input").fill("look-step");
    await saveAs.locator("button", { hasText: "Overwrite…" }).click();
    await look.locator(".tag", { hasText: "look-step" }).waitFor();
    expect(asked[0]).toContain("(team/look-step)");
    // Over the nested file, not beside it: the bare name still finds it alone.
    expect(workflow.steps.file("workspace", "team/look-step")?.text).not.toContain("Older");
    expect(workflow.steps.file("workspace", "look-step")).toBeUndefined();
    // Named by its path, it is the same file, and the template names it by the name that finds it.
    await saveAsOf(page, "look", "team/look-step");
    await page.locator("header button", { hasText: "Save" }).click();
    await waitFor(
      "the template to be written",
      async () => workflow.templates.file("workspace", "nests")?.text.includes("step: look-step") === true,
    );
    expect(workflow.templates.file("workspace", "nests")?.text).not.toContain("step: team/look-step");
  },
  60_000,
);

/** Save a step of the open template to the catalogue under `id`, saying yes to an overwrite. */
const saveAsOf = async (page: Page, step: string, id: string): Promise<void> => {
  const node = page.locator(`.workflow-node[data-step="${step}"]`);
  await node.click({ button: "right" });
  await page.locator(".workflow-menu button", { hasText: "Save to catalogue…" }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.locator("input").fill(id);
  await dialog.locator("button", { hasText: /^(Save|Overwrite…)$/ }).click();
  await dialog.waitFor({ state: "detached" });
};

test.skipIf(!usable)(
  "a template's only step can be deleted: the editor says what is missing, the file is marked, and it reads again once it is there",
  async () => {
    const { page, workflow } = await openWorkflow("/configuration", (files) =>
      files.templates.write({ scope: "workspace", id: "triage", text: TRIAGE }),
    );
    page.on("dialog", (dialog) => void dialog.accept());
    const saved = (): string | undefined => workflow.templates.file("workspace", "triage")?.text;
    const problem = page.locator(".error-banner");
    const save = page.locator("header button", { hasText: "Save" });
    await editTemplate(page, "triage");
    await page.locator('.workflow-node[data-step="look"]').click();
    await page.keyboard.press("Delete");
    await problem.filter({ hasText: "a workflow needs at least one step" }).waitFor();
    expect(await page.locator(".workflow-node").count()).toBe(0);
    await shot(page, "template-empty");
    // A file is a file: saved as it is, it is written, and its row says it does not read.
    await save.click();
    await waitFor("the empty template to be written", async () => saved() !== TRIAGE);
    const mark = configRow(page, "default/triage.workflow.yaml").locator(".fb-mark");
    await waitFor("the row to be marked", async () => (await mark.count()) > 0);

    // The first step dropped is the start; deleted with another one there, Start waits for a step.
    const drop = (tool: string, y: number): Promise<void> =>
      page
        .locator(".workflow-tool", { hasText: tool })
        .first()
        .dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 20, y } });
    await drop("Plan", 120);
    await page.locator('.workflow-node[data-step="plan"]').waitFor();
    expect(await problem.count()).toBe(0);
    await drop("Implement", 320);
    await page.locator('.workflow-node[data-step="implement"]').waitFor();
    await page.locator('.workflow-node[data-step="plan"]').click();
    await page.keyboard.press("Delete");
    await problem.filter({ hasText: 'start: "plan" is not a step' }).waitFor();
    await shot(page, "template-no-start");
    // In a narrow window too it is over the canvas, and the editor fits in the window once scrolled to.
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 360, height: size.height });
    await page.locator(".workflow-editor").scrollIntoViewIfNeeded();
    const said = (await problem.boundingBox())!;
    const canvas = (await page.locator(".workflow-canvas").boundingBox())!;
    expect(said.y).toBeGreaterThanOrEqual(canvas.y);
    expect(said.y + said.height).toBeLessThanOrEqual(canvas.y + canvas.height);
    expect(said.x + said.width).toBeLessThanOrEqual(canvas.x + canvas.width);
    const editor = (await page.locator(".workflow-editor").boundingBox())!;
    expect(editor.height).toBeLessThanOrEqual(size.height);
    await shot(page, "template-no-start-narrow");
    await page.setViewportSize(size);
    await page.locator('.workflow-node[data-step="implement"]').click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Make this the start" }).click();
    await problem.waitFor({ state: "detached" });
    await save.click();
    await waitFor("the template to be saved", async () => saved()?.includes("start: implement") === true);
    await waitFor("the mark to go", async () => (await mark.count()) === 0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a step has outcomes, and arrows take them: several to the end, several to one step",
  async () => {
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}/workflow`);
    page.on("dialog", (question) => void question.accept());
    const inspector = page.locator(".workflow-inspector");
    const review = page.locator('.workflow-node[data-step="review"]');
    const implement = page.locator('.workflow-node[data-step="implement"]');
    const waysOut = (from: string): readonly string[] =>
      (workflow.workflow()?.edges ?? [])
        .filter((edge) => edge.from === from)
        .map((edge) => `${edge.outcome ?? "any"} → ${edge.to ?? "End"}`)
        .sort();
    const addOutcome = async (name: string): Promise<void> => {
      await inspector.getByLabel("new outcome").fill(name);
      await inspector.getByLabel("new outcome").press("Enter");
      await inspector.getByLabel(`outcome ${name}`, { exact: true }).waitFor();
    };

    // The shipped review lists its outcomes, and both are connected: there is nothing left to draw.
    await review.click();
    await inspector.getByLabel("outcome approved", { exact: true }).waitFor();
    await review.click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Connect to End" }).click();
    await page.locator(".workflow-refusal", { hasText: "give it another outcome first" }).waitFor();

    // A new outcome says it leads nowhere, and the next arrow is that one: a second ending.
    await addOutcome("rejected");
    await review.locator(".tag.unconnected", { hasText: "rejected" }).waitFor();
    await page.locator(".workflow-refusal").waitFor({ state: "detached" });
    await page
      .locator(".notice", { hasText: 'the outcome "rejected" of "review" is not connected' })
      .waitFor();
    await shot(page, "outcome-unconnected");
    await inspector.locator("button", { hasText: "Add a way out that ends the workflow" }).click();
    await waitFor("the second ending", async () => waysOut("review").includes("rejected → End"));
    expect(waysOut("review")).toEqual(["approved → End", "changes-requested → implement", "rejected → End"]);

    // Two outcomes to the same step, picked from the ones without an arrow.
    await addOutcome("unclear");
    await addOutcome("too-big");
    await review.locator(".react-flow__handle-bottom").dragTo(implement.locator(".react-flow__handle-top"));
    const dialog = page.locator("dialog[open]");
    await dialog.locator("select").waitFor();
    expect(await dialog.locator("select option").allTextContents()).toEqual(["unclear", "too-big"]);
    await shot(page, "outcome-dialog");
    await dialog.locator("select").selectOption("too-big");
    await dialog.locator("button", { hasText: "Connect" }).click();
    await waitFor("the same step twice", async () => waysOut("review").includes("too-big → implement"));
    expect(waysOut("review")).toContain("changes-requested → implement");
    await shot(page, "outcomes");

    // A rename takes the arrow along, and deleting an outcome deletes its arrow.
    await review.click();
    const renamed = inspector.getByLabel("outcome rejected", { exact: true });
    await renamed.fill("abandoned");
    await renamed.press("Enter");
    await waitFor("the arrow to follow", async () => waysOut("review").includes("abandoned → End"));
    await inspector.getByLabel("delete the outcome too-big").click();
    await waitFor("the arrow to go", async () => !waysOut("review").includes("too-big → implement"));
    expect(workflow.workflow()?.steps.find((step) => step.id === "review")?.outcomes).toEqual([
      "approved",
      "changes-requested",
      "abandoned",
      "unclear",
    ]);

    // A step that lists none is asked for names, also for a second arrow to the same step.
    const plan = page.locator('.workflow-node[data-step="plan"]');
    await plan.locator(".react-flow__handle-bottom").dragTo(implement.locator(".react-flow__handle-top"));
    await dialog.locator("input").first().fill("small");
    await dialog.locator("input").nth(1).fill("large");
    await dialog.locator("button", { hasText: "Connect" }).click();
    await waitFor("both arrows", async () => waysOut("plan").length === 2);
    expect(waysOut("plan")).toEqual(["large → implement", "small → implement"]);

    // Finishing offers every outcome, and not the one that leads nowhere.
    await review.click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Jump here" }).click();
    await waitFor("the jump", async () => workflow.workflow()?.current === "review");
    await page.locator(".workflow-step button, button.workflow-step").first().click();
    await page.getByText("Finish: abandoned → End").waitFor();
    expect(
      await page.locator("button", { hasText: "Finish: unclear → not connected yet" }).isDisabled(),
    ).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "a template takes another workflow as one block, whose ways out are that workflow's outcomes",
  async () => {
    const { page } = await openWorkflow("/configuration", (workflow) => {
      workflow.templates.write({ scope: "workspace", id: "composed", text: COMPOSED });
      workflow.templates.write({ scope: "workspace", id: "triage", text: TRIAGE });
    });
    await editTemplate(page, "composed");
    const inspector = page.locator(".workflow-inspector");
    const feature = page.locator('.workflow-node.block[data-step="feature"]');
    await feature.locator(".tag", { hasText: "3 steps" }).waitFor();

    // The block says what is in it; its steps are edited in their own template.
    await feature.click();
    await inspector.locator(".workflow-contents li", { hasText: "Agent review" }).waitFor();
    expect(await inspector.getByLabel("step instructions").count()).toBe(0);
    await shot(page, "template-block");

    // The toolbox offers the other workflows, never the one being edited.
    const tools = page.locator('.workflow-tool:has(svg[aria-label="workflow"]) .label');
    expect((await tools.allTextContents()).sort()).toEqual(["Feature", "Triage"]);
    await page
      .locator(".workflow-tool", { hasText: "Triage" })
      .dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 20, y: 60 } });
    const triage = page.locator('.workflow-node.block[data-step="triage"]');
    await triage.waitFor();

    // An arrow asks which of the outcomes the workflow ends with it is; the last one left needs no
    // question.
    await triage.locator(".react-flow__handle-bottom").dragTo(feature.locator(".react-flow__handle-top"));
    const dialog = page.locator("dialog[open]");
    await dialog.locator("select").waitFor();
    expect(await dialog.locator("select option").allTextContents()).toEqual([
      "bug",
      "question",
      "however it ends",
    ]);
    await dialog.locator("button", { hasText: "Connect" }).click();
    await triage.locator(".tag.unconnected", { hasText: "question" }).waitFor();
    await triage.click({ button: "right" });
    await page.locator(".workflow-menu button", { hasText: "Connect to End" }).click();
    await inspector.locator(".workflow-ways li", { hasText: "question → End" }).waitFor();
    await shot(page, "template-block-ways");
    // Selected, a way out offers what no other one takes, not a free name.
    await page.locator(".react-flow__edge", { hasText: "question" }).locator("rect").click();
    const outcome = inspector.getByLabel("outcome");
    expect(await outcome.locator("option").allTextContents()).toEqual(["question"]);
    await page.locator("header button", { hasText: "YAML" }).click();
    const yaml = (await page.locator(".file-editor-body").textContent()) ?? "";
    expect(yaml).toContain("workflow: triage");
    expect(yaml).toContain("outcome: bug");
  },
  60_000,
);

const LONG = `label: Long
start: plan
steps:
  - { id: plan, label: Plan, instructions: Plan it., position: { x: 0, y: 0 } }
  - { id: build, label: Build, instructions: Build it., position: { x: 0, y: 120 } }
  - { id: review, label: Review, instructions: Review it., outcomes: [approved, changes-requested], position: { x: 0, y: 240 } }
  - { id: ship, label: Ship, instructions: Ship it., position: { x: 0, y: 360 } }
edges:
  - { from: plan, to: build }
  - { from: build, to: review }
  - { from: review, to: build, outcome: changes-requested }
  - { from: review, to: ship, outcome: approved }
`;

/** Draw a box around steps with Shift held, which chooses them. */
const drawBoxAround = async (page: Page, first: string, last: string): Promise<void> => {
  const boxOf = async (id: string): Promise<{ x: number; y: number; width: number; height: number }> =>
    (await page.locator(`.workflow-node[data-step="${id}"]`).boundingBox())!;
  const from = await boxOf(first);
  const to = await boxOf(last);
  await page.keyboard.down("Shift");
  await page.mouse.move(from.x - 30, from.y - 15);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width + 30, to.y + to.height + 10, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
};

test.skipIf(!usable)(
  "steps chosen together on a change are deleted after one question, but never the one it is at",
  async () => {
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}/workflow`);
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void (asked.length === 1 ? dialog.dismiss() : dialog.accept());
    });
    const inspector = page.locator(".workflow-inspector");
    const step = (id: string): Locator => page.locator(`.workflow-node[data-step="${id}"]`);

    // With the current step among them nothing is asked, and nothing goes.
    await step("plan").click();
    await step("implement").click({ modifiers: ["Control"] });
    await inspector.locator("h4", { hasText: "2 steps" }).waitFor();
    const bin = inspector.getByRole("button", { name: "Delete steps" });
    expect(await bin.isDisabled()).toBe(true);
    await page.keyboard.press("Delete");
    await page.locator(".workflow-refusal", { hasText: '"Plan": the workflow is at this step' }).waitFor();
    expect(asked).toEqual([]);
    // A template of them is the template editor's to make.
    expect(await inspector.getByRole("button", { name: /Make a template/ }).count()).toBe(0);

    await step("plan").click({ modifiers: ["Control"] });
    await step("review").click({ modifiers: ["Control"] });
    await shot(page, "change-chosen-steps");
    await bin.click();
    await waitFor("the question", async () => asked.length === 1);
    expect(asked[0]).toBe('Delete these 2 steps: "Implement", "Agent review"?');
    expect(stepIds(workflow)).toEqual(["plan", "implement", "review"]);
    await bin.click();
    await waitFor("both steps to be gone", async () => stepIds(workflow).length === 1);
    expect(stepIds(workflow)).toEqual(["plan"]);
    expect(asked.length).toBe(2);
  },
  60_000,
);

test.skipIf(!usable)(
  "the Delete key and the menu delete every step in a box drawn around them",
  async () => {
    const { page } = await openWorkflow("/configuration", (files) =>
      files.templates.write({ scope: "workspace", id: "long", text: LONG }),
    );
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void (asked.length === 1 ? dialog.dismiss() : dialog.accept());
    });
    await editTemplate(page, "long");
    await page.locator('.workflow-node[data-step="build"]').waitFor();
    await drawBoxAround(page, "build", "review");
    await page.locator(".workflow-inspector h4", { hasText: "2 steps" }).waitFor();

    await page.locator(".react-flow__nodesselection-rect").click({ button: "right" });
    await page.locator(".workflow-menu").getByRole("menuitem", { name: "Delete 2 steps" }).click();
    await waitFor("the menu's question", async () => asked.length === 1);
    expect(await page.locator(".workflow-node").count()).toBe(4);

    await drawBoxAround(page, "build", "review");
    await page.locator(".workflow-inspector h4", { hasText: "2 steps" }).waitFor();
    await page.keyboard.press("Delete");
    await waitFor("the steps to be gone", async () => (await page.locator(".workflow-node").count()) === 2);
    expect(asked).toEqual(Array(2).fill('Delete these 2 steps: "Build", "Review"?'));
  },
  60_000,
);

test.skipIf(!usable)(
  "the canvas stays where it is when the server's warnings arrive, so an arrow being drawn lands",
  async () => {
    // The answer to the first edit is held, once the edit is there, until the test lets it go.
    const released = Promise.withResolvers<void>();
    let edits = 0;
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}/workflow`, undefined, {
      handle: (request) =>
        request.method === "PUT" && ++edits === 1
          ? released.promise.then(() => workflow.handle(request))
          : undefined,
    });
    const canvasBox = (): ReturnType<Locator["boundingBox"]> =>
      page.locator(".workflow-canvas").boundingBox();
    const middleOf = async (handle: Locator): Promise<{ x: number; y: number }> => {
      const { x, y, width, height } = (await handle.boundingBox())!;
      return { x: x + width / 2, y: y + height / 2 };
    };
    const review = page.locator('.workflow-node[data-step="review"]');
    await review.click();
    const before = await canvasBox();
    const outcome = page.locator(".workflow-inspector").getByLabel("new outcome");
    await outcome.fill("rejected");
    await outcome.press("Enter");
    await review.locator(".tag.unconnected", { hasText: "rejected" }).waitFor();
    await waitFor("the edit to be held", async () => edits === 1);

    const from = await middleOf(review.locator(".react-flow__handle-bottom"));
    const to = await middleOf(page.locator('.workflow-node[data-step="implement"] .react-flow__handle-top'));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2 + 40, (from.y + to.y) / 2, { steps: 4 });
    const warning = page.locator(".notice", {
      hasText: 'the outcome "rejected" of "review" is not connected',
    });
    expect(await warning.count()).toBe(0);
    released.resolve();
    await warning.waitFor();
    expect(await canvasBox()).toEqual(before);
    // It covers a part of the graph, and the pointer goes through it.
    const over = await middleOf(warning);
    expect(
      await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.closest(".react-flow") !== null,
        over,
      ),
    ).toBe(true);
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    await waitFor(
      "the arrow",
      async () =>
        workflow.workflow()?.edges.some((edge) => edge.outcome === "rejected" && edge.to === "implement") ===
        true,
    );
    expect(await canvasBox()).toEqual(before);
  },
  60_000,
);

test.skipIf(!usable)(
  "a finished change's workflow is read, not edited: nothing to delete, add or fill in",
  async () => {
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}/workflow`, undefined, {
      finished: true,
      template: { id: "composed", text: COMPOSED },
    });
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.accept();
    });
    const inspector = page.locator(".workflow-inspector");
    const fieldsDisabled = async (count: number): Promise<void> => {
      const fields = inspector.locator("input, textarea, select");
      expect(await fields.count()).toBe(count);
      expect(await inspector.locator(":is(input, textarea, select):not(:disabled)").count()).toBe(0);
    };
    // Nothing selected: the workflow's name, instructions, questions and subagents.
    await inspector.getByLabel("workflow name").waitFor();
    await fieldsDisabled(4);
    expect(await page.locator(".workflow-toolbox").count()).toBe(0);

    await page.locator('.workflow-frame[data-block="feature"] button').click();
    await inspector.getByLabel("block name").waitFor();
    await fieldsDisabled(2);

    // Not the current step, whose delete is refused for another reason.
    await page.locator('.workflow-node[data-step="feature.implement"]').click();
    await inspector.locator("h4", { hasText: "Implement" }).waitFor();
    expect(await inspector.getByLabel("step instructions").isDisabled()).toBe(true);
    expect(await inspector.getByRole("button").count()).toBe(0);
    await page.keyboard.press("Delete");

    await clickArrow(page, "feature.plan", "feature.implement");
    await inspector.locator("h4", { hasText: "→" }).waitFor();
    await fieldsDisabled(1);
    expect(await inspector.getByRole("button").count()).toBe(0);
    await page.keyboard.press("Delete");
    await shot(page, "finished");
    expect(asked).toEqual([]);
    expect(stepIds(workflow).length).toBe(4);
  },
  60_000,
);

test.skipIf(!usable)(
  "a step file that could not be read is not called missing",
  async () => {
    const { page } = await openWorkflow(
      "/configuration",
      (files) => files.templates.write({ scope: "workspace", id: "dangling", text: DANGLING }),
      {
        handle: (request) =>
          request.path === "/api/config/index" && request.search.get("textOf") === "step"
            ? Response.json({ error: "the disk is away" }, { status: 500 })
            : undefined,
      },
    );
    await editTemplate(page, "dangling");
    await page.locator('.workflow-node[data-step="a"]').click();
    const reference = page.locator(".workflow-inspector .workflow-reference");
    await reference.locator(".hint", { hasText: "could not be read" }).waitFor();
    expect(await reference.locator(".error").count()).toBe(0);
    expect(await reference.getByRole("button").count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a block on a change opens the template it was copied from, and Back returns to the workflow",
  async () => {
    const { page } = await openWorkflow(
      `/changes/${CHANGE}/workflow`,
      (files) => {
        copyBuiltin(files, "templates", "feature");
      },
      { template: { id: "composed", text: COMPOSED } },
    );
    await page.locator('.workflow-frame[data-block="feature"] button').click();
    await shot(page, "change-block-open");
    await page.locator(".workflow-inspector").getByRole("button", { name: "Open template" }).click();
    await page.waitForURL("**/configuration");
    await page.locator(".editor-chrome h2", { hasText: "Feature" }).waitFor();
    expect(await page.locator(".configuration-editor .hint code").first().textContent()).toBe(
      "feature.workflow.yaml",
    );
    await shot(page, "change-block-opened");
    await page.goBack();
    await page.locator('.workflow-frame[data-block="feature"]').waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a block's built-in template opens read-only from a change, one that is turned off opens to edit, and one that is gone says so",
  async () => {
    let gone = false;
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}/workflow`, undefined, {
      template: { id: "composed", text: COMPOSED },
      handle: (request) =>
        gone && request.path === `/api/changes/${CHANGE}/workflow/library`
          ? { templates: [], steps: [], nameable: [], workspace: "default" }
          : undefined,
    });
    const openTemplate = async (): Promise<void> => {
      await page.locator('.workflow-frame[data-block="feature"] button').click();
      await page.locator(".workflow-inspector").getByRole("button", { name: "Open template" }).click();
    };
    await openTemplate();
    await page.locator(".configuration-editor").getByText("builtin:feature").waitFor();
    expect(await page.getByRole("button", { name: "Save", exact: true }).count()).toBe(0);

    workflow.templates.write({
      scope: "workspace",
      id: "feature",
      text: LONG.replace("label: Long", "label: Resting\nenabled: false"),
    });
    await page.goBack();
    await openTemplate();
    await page.locator('.configuration-editor .workflow-node[data-step="ship"]').waitFor();
    expect(await page.locator(".editor-chrome h2").textContent()).toBe("Resting");

    gone = true;
    await page.goBack();
    await openTemplate();
    await page
      .locator(".workflow-messages .error-banner", { hasText: 'no workflow template "feature"' })
      .waitFor();
    expect(new URL(page.url()).pathname).toBe(`/changes/${CHANGE}/workflow`);
    await shot(page, "change-block-gone");
  },
  60_000,
);

test.skipIf(!usable)(
  "on a remote change, a block's template opens from that change's own server",
  async () => {
    const gateway = "/remote/hosted";
    const theirs = fakeWorkflow(fake, CHANGE, "composed", [
      { scope: "workspace", id: "composed", text: COMPOSED },
    ]);
    const changes = fakeChanges([{ id: CHANGE, title: "Remote change", state: "Implementation" }]);
    const ours = fakeWorkflow(fake, "LOCAL");
    const page = await open(`/changes/${CHANGE}/workflow?source=hosted`, {
      answers: {
        "/api/workspaces": {
          workspaces: [
            { id: "default", name: "Default workspace" },
            // Their server calls the workspace "default" too: only the source tells them apart.
            {
              id: "hosted",
              name: "Hosted",
              remote: { url: "http://remote.example:4100", workspace: "default" },
            },
          ],
          platform: "linux",
        } as WorkspacesResponseDto,
        "/api/remotes/availability": {
          instance: "workflow-test",
          revision: 1,
          availability: [{ source: "hosted", status: { _tag: "available" }, generation: "g1", revision: 1 }],
        } satisfies RemoteAvailabilitySnapshotDto,
        [`${gateway}/api/terminals`]: {},
        [`${gateway}/api/workflow-pointers`]: {},
        [`${gateway}/api/power`]: { phase: "disarmed", agents: [] },
        [`${gateway}/api/projects`]: { projects: [] },
      },
      handle: (request) => {
        if (!request.path.startsWith(gateway)) return ours.handle(request);
        const theirRequest = { ...request, path: request.path.slice(gateway.length) };
        return theirs.handle(theirRequest) ?? changes.handle(theirRequest);
      },
    });
    const openTemplate = async (): Promise<void> => {
      await page.locator('.workflow-frame[data-block="feature"] button').click();
      await page.locator(".workflow-inspector").getByRole("button", { name: "Open template" }).click();
      await page.waitForURL("**/configuration");
    };
    /** The servers the template's file was read from, by root. */
    const readFrom = (): readonly string[] =>
      fake()
        .requests.filter(
          ({ path, search }) =>
            path.endsWith("/api/files/read") && search.get("file") === "feature.workflow.yaml",
        )
        .map(({ path, search }) => `${path.startsWith(gateway) ? "theirs" : "ours"}:${search.get("root")}`);

    await openTemplate();
    await page.locator(".configuration-editor").getByText("builtin:feature").waitFor();
    expect(await page.getByRole("button", { name: "Save", exact: true }).count()).toBe(0);
    expect(new Set(readFrom())).toEqual(new Set(["theirs:builtin"]));

    // Their workspace's own copy hides it: that one opens, to edit there.
    theirs.templates.write({
      scope: "workspace",
      id: "feature",
      text: LONG.replace("label: Long", "label: Theirs"),
    });
    await page.goBack();
    await openTemplate();
    await page.locator('.configuration-editor .workflow-node[data-step="ship"]').waitFor();
    expect(await page.locator(".editor-chrome h2").textContent()).toBe("Theirs");
    expect(readFrom().at(-1)).toBe("theirs:workspace");
    await shot(page, "change-block-remote");
  },
  60_000,
);

test.skipIf(!usable)(
  "a block's template from a repository opens in the change's Files tab",
  async () => {
    const repo = "/repos/api";
    const path = ".corvi/feature.workflow.yaml";
    const tabsRead = Promise.withResolvers<void>();
    const { page } = await openWorkflow(`/changes/${CHANGE}/workflow`, undefined, {
      template: { id: "composed", text: COMPOSED },
      handle: ({ path: route, search }) => {
        if (route === `/api/changes/${CHANGE}`)
          return {
            ...change,
            id: CHANGE,
            checkouts: [{ path: repo, location: "new", branch: { kind: "change" } }],
          };
        if (route === `/api/changes/${CHANGE}/workflow/library`)
          return {
            templates: [
              { key: "repository:api:feature", id: "feature", label: "Feature", source: "repository" },
            ],
            steps: [],
            workspace: "default",
          };
        if (route === `/api/changes/${CHANGE}/tabs`)
          return tabsRead.promise.then(() => ({
            tabs: [{ id: "review", title: "Files", extension: "review", layout: "full" }],
          }));
        const review = `/api/ext/review/changes/${CHANGE}/`;
        if (route === `${review}shelves`) return [];
        if (route === `${review}local`)
          return { repo, name: "api", files: [], unpushed: 0, tracked: true } satisfies LocalStatus;
        if (search.get("root") !== "checkout" && !(route === "/api/files/list" && search.has("change")))
          return undefined;
        if (route === "/api/files/list") return { entries: [] };
        if (route === "/api/config/index") return { files: [], skills: [] };
        if (route === "/api/files/read" && search.get("file") === path)
          return { _tag: "Text", text: LONG, revision: "r1", bytes: LONG.length };
        return undefined;
      },
    });
    await page.locator('.workflow-frame[data-block="feature"] button').click();
    const openTemplate = page.locator(".workflow-inspector").getByRole("button", { name: "Open template" });
    // Whether there is a Files tab is not known yet: it does not say there is none.
    await openTemplate.click();
    await page.locator(".workflow-messages", { hasText: "still being read" }).waitFor();
    tabsRead.resolve();
    await page.locator('.tool-strip .tool-tab[title="Files"]').waitFor();
    await openTemplate.click();
    await page.waitForURL(`**/changes/${CHANGE}/review`);
    await page.locator('.viewer-config-editor .workflow-node[data-step="ship"]').waitFor();
    expect(await page.locator(".viewer-path").textContent()).toBe(path);
    expect(await page.locator(".viewer-config-editor .hint code").count()).toBe(0);
    await shot(page, "change-block-repository");
  },
  60_000,
);

test.skipIf(!usable)(
  "a block opens its template in the same editor, asking about unsaved edits first, and Back returns",
  async () => {
    const { page, workflow } = await openWorkflow("/configuration", (files) => {
      files.templates.write({ scope: "workspace", id: "composed", text: COMPOSED });
      copyBuiltin(files, "templates", "feature");
    });
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void (asked.length === 1 ? dialog.dismiss() : dialog.accept());
    });
    await editTemplate(page, "composed");
    const title = page.locator(".editor-chrome h2");
    const inspector = page.locator(".workflow-inspector");
    await page.locator('.workflow-node[data-step="complete"]').click();
    const name = inspector.getByLabel("step name");
    await name.fill("Complete it");
    await name.press("Enter");
    await page.locator('.workflow-node[data-step="feature"]').click();
    await shot(page, "template-block-open");

    // Unsaved, it asks first; declined, the template stays open as it was.
    await inspector.getByRole("button", { name: "Open template" }).click();
    await waitFor("the question", async () => asked.length === 1);
    expect(asked[0]).toBe("Save the changes to composed.workflow.yaml and open feature.workflow.yaml?");
    expect(await title.textContent()).toBe("Feature and complete");

    // Accepted, it is saved and the inner template opens, with the way back.
    await inspector.getByRole("button", { name: "Open template" }).click();
    await waitFor("the inner template", async () => (await title.textContent()) === "Feature");
    expect(workflow.templates.file("workspace", "composed")?.text).toContain("label: Complete it");
    await page.locator('.workflow-node[data-step="review"]').waitFor();
    await shot(page, "template-block-opened");
    await page.getByRole("button", { name: "Back to Feature and complete" }).click();
    await waitFor("the outer template", async () => (await title.textContent()) === "Feature and complete");
    await page.locator('.workflow-node.block[data-step="feature"]').waitFor();
    expect(await page.getByRole("button", { name: /^Back to/ }).count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a block's built-in template opens read-only, with the way back, and Copy to makes the workspace's own",
  async () => {
    const { page, workflow } = await openWorkflow("/configuration", (files) =>
      files.templates.write({ scope: "workspace", id: "composed", text: COMPOSED }),
    );
    await editTemplate(page, "composed");
    const view = page.locator(".configuration-editor");
    await page.locator('.workflow-node[data-step="feature"]').click();
    await page.locator(".workflow-inspector").getByRole("button", { name: "Open template" }).click();
    await view.getByText("builtin:feature").waitFor();
    expect(await page.getByRole("button", { name: "Save", exact: true }).count()).toBe(0);

    // Back returns to the template it was opened from.
    await page.getByRole("button", { name: "Back to Feature and complete" }).click();
    await page.locator('.workflow-node.block[data-step="feature"]').waitFor();

    // Opened again, it copies to the workspace as the tree's Built-in would.
    await page.locator('.workflow-node[data-step="feature"]').click();
    await page.locator(".workflow-inspector").getByRole("button", { name: "Open template" }).click();
    await view.getByRole("button", { name: "Copy to Default workspace" }).click();
    await waitFor("the copy", async () => workflow.templates.file("workspace", "feature") !== undefined);
    expect(workflow.templates.file("workspace", "feature")?.text).toBe(
      workflow.templates.file("builtin", "feature")?.text,
    );
    await page.getByRole("button", { name: "Save", exact: true }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "Back with an unsaved edit in the inner template asks first: declined it stays, accepted it saves",
  async () => {
    const { page, workflow } = await openWorkflow("/configuration", (files) => {
      files.templates.write({ scope: "workspace", id: "composed", text: COMPOSED });
      copyBuiltin(files, "templates", "feature");
    });
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void (asked.length === 1 ? dialog.dismiss() : dialog.accept());
    });
    await editTemplate(page, "composed");
    const title = page.locator(".editor-chrome h2");
    const inspector = page.locator(".workflow-inspector");
    await page.locator('.workflow-node[data-step="feature"]').click();
    await inspector.getByRole("button", { name: "Open template" }).click();
    await waitFor("the inner template", async () => (await title.textContent()) === "Feature");
    // The inner template's name, in its settings (nothing selected).
    await page.locator(".react-flow__pane").click({ position: { x: 20, y: 20 } });
    const name = inspector.getByLabel("workflow name");
    await name.fill("Feature it");
    await name.press("Enter");

    const back = page.getByRole("button", { name: "Back to Feature and complete" });
    await back.click();
    await waitFor("the question", async () => asked.length === 1);
    expect(asked[0]).toBe("Save the changes to feature.workflow.yaml and go back to composed.workflow.yaml?");
    expect(await title.textContent()).toBe("Feature");
    await back.click();
    await waitFor("the outer template", async () => (await title.textContent()) === "Feature and complete");
    expect(workflow.templates.file("workspace", "feature")?.text).toContain("label: Feature it");
  },
  60_000,
);

test.skipIf(!usable)(
  "chosen steps become a template with a block in their place, and a block is written out in place",
  async () => {
    const { page, workflow } = await openWorkflow("/configuration", (files) =>
      files.templates.write({ scope: "workspace", id: "long", text: LONG }),
    );
    await editTemplate(page, "long");
    const inspector = page.locator(".workflow-inspector");
    await page.locator('.workflow-node[data-step="build"]').click();
    // Steps a block cannot stand for are refused before anything is asked: these have two ways in.
    await page.locator('.workflow-node[data-step="ship"]').click({ modifiers: ["Control"] });
    await inspector.getByRole("button", { name: "Make a template of these steps…" }).click();
    await page.locator(".workflow-refusal", { hasText: /cannot be one block: .*one way in/ }).waitFor();
    await shot(page, "template-extract-refused");
    expect(await page.locator("dialog[open]").count()).toBe(0);

    await page.locator('.workflow-node[data-step="ship"]').click({ modifiers: ["Control"] });
    await page.locator('.workflow-node[data-step="review"]').click({ modifiers: ["Control"] });
    await inspector.locator("h4", { hasText: "2 steps" }).waitFor();
    expect(await page.locator(".workflow-node.selected").count()).toBe(2);
    await shot(page, "template-chosen-steps");
    // A box drawn with Shift held chooses the steps inside it, as the clicks did.
    await page.locator(".react-flow__pane").click({ position: { x: 20, y: 20 } });
    await drawBoxAround(page, "build", "review");
    await inspector.locator("h4", { hasText: "2 steps" }).waitFor();
    expect(await inspector.locator(".workflow-contents li").allTextContents()).toEqual(["Build", "Review"]);
    await inspector.getByRole("button", { name: "Make a template of these steps…" }).click();
    const dialog = page.locator("dialog[open]");
    await dialog.getByLabel("Template id").fill("work");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    const saved = workflow.templates.file("workspace", "work")?.text ?? "";
    expect(saved).toContain("start: build");
    expect(saved).toContain("outcome: approved");
    const block = page.locator('.workflow-node.block[data-step="work"]');
    await block.waitFor();
    expect(await page.locator(".workflow-node").count()).toBe(3);
    // Its way out is the steps' way out, and the toolbox offers the new template.
    await page
      .locator('.react-flow__edge[aria-label="Edge from work to ship"]')
      .waitFor({ state: "attached" });
    await page
      .locator('.workflow-tool:has(svg[aria-label="workflow"]) .label')
      .getByText("work", { exact: true })
      .waitFor();
    await shot(page, "template-extracted");

    // Written out again: the template's steps, framed, editable here.
    await block.click();
    await inspector.getByRole("button", { name: "Write out here" }).click();
    await page.locator('.workflow-frame[data-block="work"]').waitFor();
    await page.locator('.workflow-node[data-step="work.review"]').click();
    expect(await inspector.getByLabel("step name").isDisabled()).toBe(false);
    await shot(page, "template-written-out");
    await page.locator(".page button.create", { hasText: "Save" }).click();
    await waitFor("the template to be saved", async () =>
      (workflow.templates.file("workspace", "long")?.text ?? "").includes("block: work"),
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a template whose block points to a missing workflow, or to itself, says so",
  async () => {
    const { page } = await openWorkflow("/configuration", (workflow) =>
      workflow.templates.write({
        scope: "workspace",
        id: "odd",
        text: "label: Odd\nsteps: [{ id: a, workflow: gone }, { id: b, workflow: odd }]\nedges: [{ from: a, to: b }]\n",
      }),
    );
    await editTemplate(page, "odd");
    const error = page.locator(".workflow-inspector .workflow-reference .error");
    await page.locator('.workflow-node[data-step="a"]').click();
    await error.filter({ hasText: 'No workflow template "gone" here' }).waitFor();
    await page.locator('.workflow-node[data-step="b"]').click();
    await error.filter({ hasText: "it contains itself (odd → odd)" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a change shows a block's steps in a frame, named wherever a step's name alone would not tell",
  async () => {
    const workflow = fakeWorkflow(fake, CHANGE, "composed", [
      { scope: "workspace", id: "composed", text: COMPOSED },
    ]);
    const changes = fakeChanges([{ id: CHANGE, title: "Workflow page", state: "Implementation" }]);
    const page = await open(`/changes/${CHANGE}/workflow`, {
      handle: (request) => workflow.handle(request) ?? changes.handle(request),
    });
    const frame = page.locator('.workflow-frame[data-block="feature"]');
    await frame.waitFor();
    expect(await page.locator(".workflow-node").count()).toBe(4);
    expect(await page.locator(".workflow-status").textContent()).toContain("Feature › Plan");
    await shot(page, "change-frame");

    // The frame is around the block's steps and no others.
    const box = (await frame.boundingBox())!;
    const middle = async (step: string): Promise<number> => {
      const node = (await page.locator(`.workflow-node[data-step="${step}"]`).boundingBox())!;
      return node.y + node.height / 2;
    };
    for (const step of ["feature.plan", "feature.implement", "feature.review"]) {
      expect(await middle(step)).toBeGreaterThan(box.y);
      expect(await middle(step)).toBeLessThan(box.y + box.height);
    }
    expect(await middle("complete")).toBeGreaterThan(box.y + box.height);

    // Its name selects it: what it says of all its steps is edited there.
    await frame.locator("button").click();
    const instructions = page.locator(".workflow-inspector").getByLabel("block instructions");
    // The instructions box looks like the name field above it, not the browser's grey textarea,
    // and is as wide.
    const look = (field: Locator): Promise<(string | number)[]> =>
      field.evaluate((element) => {
        const style = getComputedStyle(element);
        const { width } = element.getBoundingClientRect();
        return [style.backgroundColor, style.borderTopColor, style.borderTopLeftRadius, width];
      });
    expect(await look(instructions)).toEqual(
      await look(page.locator(".workflow-inspector").getByLabel("block name")),
    );
    await instructions.fill("Commit between steps.");
    await instructions.blur();
    await waitFor(
      "the block's instructions to be saved",
      async () => workflow.workflow()?.blocks?.[0]?.instructions === "Commit between steps.",
    );
    await shot(page, "change-frame-selected");
    // Selected, it is still behind them: a step inside it is what a click there reaches.
    await page.locator('.workflow-node[data-step="feature.plan"]').click();
    await page.locator('.workflow-node[data-step="feature.plan"].selected').waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a step or a workflow dropped inside a block's frame joins that block",
  async () => {
    const { page } = await openWorkflow("/configuration", (workflow) => {
      workflow.templates.write({ scope: "workspace", id: "triage", text: TRIAGE });
      workflow.templates.write({
        scope: "workspace",
        id: "framed",
        text: `label: Framed
steps:
  - { id: g.a, block: g, label: First, instructions: x, position: { x: 0, y: 0 } }
  - { id: g.b, block: g, label: Last, instructions: x, position: { x: 0, y: 400 } }
edges: [{ from: g.a, to: g.b }]
blocks: [{ id: g, workflow: elsewhere, label: Group }]
`,
      });
    });
    await editTemplate(page, "framed");
    const frame = page.locator('.workflow-frame[data-block="g"]');
    await frame.waitFor();
    const drop = async (tool: string, down: number): Promise<void> => {
      const box = (await frame.boundingBox())!;
      const pane = (await page.locator(".react-flow__pane").boundingBox())!;
      await page.locator(".workflow-tool", { hasText: tool }).dragTo(page.locator(".react-flow__pane"), {
        targetPosition: { x: box.x - pane.x + box.width * 0.8, y: box.y - pane.y + box.height * down },
      });
    };
    await drop("Human review", 0.35);
    const review = page.locator('.workflow-node[data-step="human-review"]');
    await review.locator(".tag.unconnected", { hasText: "changes-requested" }).waitFor();
    // Its outcomes without an arrow take a row of their own rather than stretch it and the frame.
    expect((await review.boundingBox())!.width).toBeLessThan(260);
    await shot(page, "dropped-in-frame");
    await drop("Triage", 0.65);
    await page.locator('.workflow-node.block[data-step="triage"]').waitFor();
    await page.locator("header button", { hasText: "YAML" }).click();
    const yaml = (await page.locator(".file-editor-body").textContent()) ?? "";
    expect(yaml).toMatch(/step: human-review\s*block: g/);
    expect(yaml).toMatch(/workflow: triage\s*block: g/);
  },
  60_000,
);

test.skipIf(!usable)(
  "an agent that waits for setup is named beside the step, and starts now, is dropped, or goes by itself",
  async () => {
    const { page, workflow } = await openWorkflow(`/changes/${CHANGE}`);
    await page.locator("button.workflow-step").waitFor();
    const waits = page.locator("button.workflow-agent-waits");
    expect(await waits.count()).toBe(0);
    for (const [item, asked] of [
      ["Start the agent now", "start"],
      ["Don't start the agent", "drop"],
    ] as const) {
      workflow.holdAgent(true);
      await waits.waitFor();
      expect(await waits.textContent()).toContain("Agent starts after setup");
      await waits.click();
      if (process.env.CORVI_WORKFLOW_SHOTS)
        await page.screenshot({ path: join(process.env.CORVI_WORKFLOW_SHOTS, `agent-${asked}.png`) });
      await page.getByText(item, { exact: true }).click();
      await waits.waitFor({ state: "detached" });
      expect(workflow.agentAsks.at(-1)).toBe(asked);
    }
    workflow.holdAgent(true);
    await waits.waitFor();
    workflow.holdAgent(false);
    await waits.waitFor({ state: "detached" });
    expect(workflow.agentAsks).toEqual(["start", "drop"]);
  },
);
