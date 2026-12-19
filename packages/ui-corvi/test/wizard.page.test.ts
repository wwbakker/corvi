import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { budget, until } from "@corvi/test-support/wait";
import { fakeChanges } from "./page/changes.ts";
import { editorLoaded, editorText, fillEditor } from "./page/editor.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The wizard's "Start an agent on the workflow": offered only with a workflow to follow, sent with
 * the create when ticked, and remembered per workspace; and the draft itself: where it opens, what it
 * keeps when you leave it, and a template that arrives late. What the server does with a create is its own
 * (`tests/integration/app/orchestrator.test.ts`, `apps/server/test/changes.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("wizard");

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

/** The page beside one change, with the shipped template: a lone `# `. `held` keeps the wizard's
 * answer back until it settles. */
const openIdeas = (path: string, held?: Promise<void>): Promise<Page> => {
  const changes = fakeChanges([{ id: "PROJ-1", title: "First change", state: "Implementation" }]);
  return open(path, {
    handle: async (request) => {
      if (request.path === "/api/wizard") await held;
      return changes.handle(request);
    },
  });
};

test.skipIf(!usable)(
  "New starts an idea from the column or the overview",
  async () => {
    // One control in two places: the overview's header has it, and so does the column beside the
    // Ideas heading — the entries it adds to. Both say the same word and open the same wizard.
    const page = await openIdeas("/");
    await page.waitForSelector(".change-card");

    expect((await page.locator(".page > .page-chrome .create").innerText()).trim()).toBe("New");
    // The column's is the glyph, with the word as its label (docs/manual/interface.md).
    expect(await page.locator(".sidebar .ideas-row .create").getAttribute("aria-label")).toBe("new idea");

    await page.locator(".sidebar .ideas-row .create").click();
    await page.waitForSelector(".wizard");
    expect(new URL(page.url()).pathname).toBe("/new");
  },
  60_000,
);

test.skipIf(!usable)(
  "a new idea opens on its plan, with the title the first thing to type",
  async () => {
    // Starting an idea should cost no click: the wizard opens with the keyboard in the plan, on
    // the heading that names the change (packages/ui-corvi/src/wizard/Wizard.tsx). The shipped template is
    // a lone `# ` — a heading with no title — so what is typed next is the title.
    const page = await openIdeas("/new");
    await page.waitForSelector(".wizard-body");
    const editor = page.locator(".wizard-plan .md-editor");
    await page.waitForFunction(() => document.activeElement?.classList.contains("cm-content"));
    expect(await editorText(editor)).toBe("# ");

    await page.keyboard.type("Typed without a click");
    await page.waitForFunction(
      () =>
        document.querySelector(".sidebar .entry.change.state-ideation .subject")?.textContent ===
        "Typed without a click",
    );
    expect(await page.locator(".wizard-sections .form").getByLabel("Title").inputValue()).toBe(
      "Typed without a click",
    );
    expect(await editorText(editor)).toBe("# Typed without a click");

    // Back into the same draft: the keyboard is in the plan again, and the title you wrote is
    // left as it is — not selected, so the next keystroke adds to it rather than replacing it.
    await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
    await page.waitForSelector(".change-card");
    await page.locator(".sidebar .ideas-row .create").click();
    await page.waitForSelector(".wizard-body");
    await page.waitForFunction(() => document.activeElement?.classList.contains("cm-content"));
    expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
    await page.keyboard.type("!");
    expect(await editorText(editor)).toBe("# Typed without a click!");
  },
  60_000,
);

test.skipIf(!usable)(
  "a half-filled idea is still there after leaving the wizard",
  async () => {
    // The promise this change is about: leaving /new loses nothing. The form lives in the App
    // (packages/ui-corvi/src/wizard/draft.ts), and the column's row under Ideas is the way back to it.
    const page = await openIdeas("/");
    await page.waitForSelector(".change-card");

    await page.locator(".sidebar .ideas-row .create").click();
    await page.waitForSelector(".wizard");
    // The draft row is where "here" is while the wizard is open, not the overview entry.
    expect(await page.locator(".sidebar .entry.change.state-ideation.current").count()).toBe(1);
    expect(await page.locator(".sidebar > button.entry.current").count()).toBe(0);

    // The template first: filling selects everything to type over it, which is only the
    // template once it has arrived.
    await editorLoaded(page.locator(".wizard-plan .md-editor"));
    await fillEditor(
      page.locator(".wizard-plan .md-editor"),
      "# A half-written idea\n\nThe first paragraph of the plan.",
    );

    // The row says what the draft is called while it is being typed: its plan's heading.
    const row = page.locator(".sidebar .entry.change.state-ideation");
    await page.waitForFunction(
      () =>
        document.querySelector(".sidebar .entry.change.state-ideation .subject")?.textContent ===
        "A half-written idea",
    );

    // Leave for the overview: the draft is no longer the page, and the row is where it waits.
    await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
    await page.waitForSelector(".change-card");
    expect(await row.count()).toBe(1);
    expect(await page.locator(".sidebar .entry.change.state-ideation.current").count()).toBe(0);

    // Back through the row: the plan and the fields are where they were left. (The fields are
    // found in the details form: the steps' dialogs carry fields of their own with familiar
    // names.)
    await row.click();
    await page.waitForSelector(".wizard-body");
    expect(new URL(page.url()).pathname).toBe("/new");
    expect(await page.locator(".wizard-sections .form").getByLabel("Title").inputValue()).toBe(
      "A half-written idea",
    );
    expect(await editorText(page.locator(".wizard-plan .md-editor"))).toBe(
      "# A half-written idea\n\nThe first paragraph of the plan.",
    );

    // The other way in — the New button — opens the same draft, not a second, empty one.
    await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
    await page.waitForSelector(".change-card");
    await page.locator(".sidebar .ideas-row .create").click();
    await page.waitForSelector(".wizard-body");
    expect(await page.locator(".wizard-sections .form").getByLabel("Title").inputValue()).toBe(
      "A half-written idea",
    );
    expect(await row.count()).toBe(1);

    // Discarding is the one thing that throws it away.
    await page.getByRole("button", { name: "Discard" }).click();
    await page.waitForSelector(".change-card");
    expect(await row.count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "typing in the wizard before the template arrives keeps the caret where you are",
  async () => {
    // Held mid-sentence: the template lands while a sentence is being typed.
    let releaseWizard = (): void => {};
    const wizardHold = new Promise<void>((resolve) => (releaseWizard = resolve));
    const page = await openIdeas("/", wizardHold);
    await page.waitForSelector(".change-card");
    await page.locator(".sidebar .ideas-row .create").click();
    await page.waitForSelector(".wizard");
    await until(async () => fake().requests.some((one) => one.path === "/api/wizard"), true);

    const editor = page.locator(".wizard-plan .md-editor");
    await editor.locator(".cm-content").click();
    await page.keyboard.type("# My early heading\n\nFirst ");

    // Release `/api/wizard` mid-sentence and wait for its response to land before finishing.
    const wizardAnswered = page.waitForResponse((res) => res.url().includes("/api/wizard"));
    releaseWizard();
    await wizardAnswered;
    await page.keyboard.type("paragraph stays on line three.");

    expect(await editorText(editor)).toBe("# My early heading\n\nFirst paragraph stays on line three.");
    await page.getByRole("button", { name: "Discard" }).click();
    await page.waitForSelector(".change-card");
  },
  60_000,
);
