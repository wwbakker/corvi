import { expect, test } from "bun:test";
import { budget, until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The wizard's "Start an agent on the workflow": offered only with a workflow to follow, sent with
 * the create when ticked, and remembered per workspace. What the server does with it is its own
 * (`tests/integration/app/orchestrator.test.ts`, `apps/server/test/changes.test.ts`).
 */
const { usable, open } = await usePageHarness("wizard");

const WORKFLOW = { key: "global:feature", id: "feature", label: "Feature" } as const;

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
