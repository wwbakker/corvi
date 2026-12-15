import { expect, test } from "bun:test";
import { budget, until } from "@corvi/test-support/wait";
import { editorLoaded, editorText } from "./page/editor.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The wizard's "Start an agent on the workflow": offered only with a workflow to follow, sent with
 * the create when ticked, and remembered per workspace. What the server does with it is its own
 * (`tests/integration/app/orchestrator.test.ts`, `apps/server/test/changes.test.ts`).
 */
const { usable, open } = await usePageHarness("wizard");

const WORKFLOW = { key: "workspace:feature", id: "feature", label: "Feature" } as const;

/** The fake's wizard spec and create, with the bodies the page posted. */
const wizardApi = (): { readonly handle: FakeHandler; readonly creates: Record<string, unknown>[] } => {
  const creates: Record<string, unknown>[] = [];
  const handle: FakeHandler = (request) => {
    const route = `${request.method} ${request.path}`;
    if (route === "GET /api/wizard") {
      return { steps: [], planTemplate: "# Agent idea\n", workflows: [WORKFLOW], defaultWorkflow: "feature" };
    }
    if (route === "POST /api/changes") {
      const body = request.body as Record<string, unknown>;
      creates.push(body);
      return {
        change: {
          id: body["id"],
          title: "Agent idea",
          state: "Ideation",
          workspace: "default",
          checkouts: [],
        },
        provision: [],
      };
    }
    return undefined;
  };
  return { handle, creates };
};

test.skipIf(!usable)(
  "the agent is offered only with a workflow, and a ticked box is sent with the create",
  async () => {
    const api = wizardApi();
    const page = await open("/new", { handle: api.handle });
    const box = page.getByLabel("start an agent on the workflow");
    await box.waitFor({ timeout: budget(10_000) });
    // Offered once the workspace's workflows are read (the default is selected), and off until
    // first chosen.
    await until(async () => box.isEnabled(), true, budget(10_000), 50);
    expect(await box.isChecked()).toBe(false);

    // No workflow, nothing to follow: not offered, and not sent.
    await box.check();
    await page.getByLabel("new change workflow").selectOption("");
    await until(async () => box.isDisabled(), true, budget(5_000), 50);
    expect(await box.isChecked()).toBe(false);
    await page.getByText("Choose a workflow for an agent to follow.").waitFor({ timeout: budget(5_000) });

    await page.getByLabel("new change workflow").selectOption(WORKFLOW.key);
    expect(await box.isChecked()).toBe(true);
    await page.getByRole("button", { name: /Create idea/ }).click();
    await until(async () => api.creates.length, 1, budget(5_000), 50);
    expect(api.creates[0]).toMatchObject({ workflow: WORKFLOW.key, startAgent: true });
  },
  60_000,
);

test.skipIf(!usable)(
  "the choice last made in the workspace is the box's starting value",
  async () => {
    const page = await open(
      "/new",
      { handle: wizardApi().handle },
      {
        init: () => {
          document.cookie = "corvi:start-agent:create:default=1; path=/";
        },
      },
    );
    const box = page.getByLabel("start an agent on the workflow");
    await box.waitFor({ timeout: budget(10_000) });
    await until(async () => box.isEnabled(), true, budget(10_000), 50);
    expect(await box.isChecked()).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "a click into the empty plan before the template arrives types over the template's heading",
  async () => {
    // Held until the editor has been clicked: the template then lands under a caret that has no
    // place of its own yet, and the page opens on the heading as if it had been there first.
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const page = await open("/", { handle: wizardApi().handle });
    await page.route("**/api/wizard**", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(new URL("/new", page.url()).href, { waitUntil: "domcontentloaded" });

    const editor = page.locator(".wizard-plan .md-editor");
    await editor.locator(".cm-content").click({ timeout: budget(10_000) });
    const answered = page.waitForResponse((response) => response.url().includes("/api/wizard"));
    release?.();
    await answered;
    await editorLoaded(editor);
    await until(async () => editorText(editor), "# Agent idea\n", budget(5_000), 50);

    await page.keyboard.type("My idea");
    expect(await editorText(editor)).toBe("# My idea\n");
  },
  60_000,
);

test.skipIf(!usable)(
  "a template that arrives while you type in another field leaves the keyboard in that field",
  async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const page = await open("/", { handle: wizardApi().handle });
    await page.route("**/api/wizard**", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(new URL("/new", page.url()).href, { waitUntil: "domcontentloaded" });

    // Into the empty plan, then on to the change id before the template is there.
    const editor = page.locator(".wizard-plan .md-editor");
    await editor.locator(".cm-content").click({ timeout: budget(10_000) });
    const id = page.locator(".wizard-sections .form").getByLabel("Change id");
    await id.click();
    await page.keyboard.type("PROJ-");
    const answered = page.waitForResponse((response) => response.url().includes("/api/wizard"));
    release?.();
    await answered;
    await editorLoaded(editor);
    await until(async () => editorText(editor), "# Agent idea\n", budget(5_000), 50);

    // The plan is seeded, and what is typed next still goes into the field.
    await page.keyboard.type("7");
    expect(await id.inputValue()).toBe("PROJ-7");
    expect(await editorText(editor)).toBe("# Agent idea\n");

    // Back in the plan by keyboard rather than a click, which would place a caret of its own: it
    // opens on the template's heading, not ahead of the template.
    await editor.locator(".cm-content").focus();
    await page.keyboard.type("My idea");
    expect(await editorText(editor)).toBe("# My idea\n");
  },
  60_000,
);
