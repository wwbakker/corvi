import { expect, test } from "bun:test";
import { budget, until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The Feedback page's automated pickup and its Orchestrator tab, in the page: an entry is marked
 * with a workflow (which the save requires), and the tab starts the workspace's orchestrator and
 * mounts the slot's pane with the workspace as its owner.
 *
 * The fake keeps one entry and an orchestrator that can be started and stopped. What the server
 * does with a mark and a start is its own (`tests/integration/app/orchestrator.test.ts`).
 */
const { usable, open } = await usePageHarness("feedback");

const FEEDBACK = { id: "20261201-100000-demo", description: "Demo feedback" } as const;
const WORKFLOW = { key: "global:feature", id: "feature", label: "Feature" } as const;
const ORCHESTRATOR = {
  session: "w-orchestrator",
  socket: "/api/orchestrator/default/terminal/socket",
} as const;

/** The fake's feedback and orchestrator, with what the page did to them. */
const feedbackApi = (): { readonly handle: FakeHandler; readonly edits: unknown[] } => {
  const edits: unknown[] = [];
  let entry: Record<string, unknown> = {
    id: FEEDBACK.id,
    kind: "issue",
    status: "open",
    source: "user",
    description: FEEDBACK.description,
    tags: [],
    images: [],
    metadata: {
      workspace: "default",
      repositories: [{ path: "/repos/demo", location: "new", branch: { kind: "change" } }],
    },
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  };
  let running = false;
  const pane = (): unknown =>
    running
      ? { workspace: "default", running: true, sessionId: ORCHESTRATOR.session, socket: ORCHESTRATOR.socket }
      : { workspace: "default", running: false };
  const handle: FakeHandler = (request) => {
    const route = `${request.method} ${request.path}`;
    if (route === "GET /api/feedback") return { entries: [entry] };
    if (route === "GET /api/wizard") return { steps: [], planTemplate: "# ", workflows: [WORKFLOW] };
    if (route === `PATCH /api/feedback/${FEEDBACK.id}`) {
      const edit = request.body as Record<string, unknown>;
      edits.push(edit);
      const { pickup: _before, ...rest } = entry;
      const pickup = "pickup" in edit ? edit["pickup"] : entry["pickup"];
      entry = pickup === null || pickup === undefined ? rest : { ...rest, pickup };
      return entry;
    }
    if (route === "GET /api/orchestrator/status") {
      const queue = entry["pickup"] === undefined ? [] : [entry];
      return {
        workspace: "default",
        maxActive: 3,
        active: 0,
        freeSlots: 3,
        queue,
        changes: [],
        revision: "r",
      };
    }
    if (route === "GET /api/orchestrator/pane") return pane();
    if (route === "POST /api/orchestrator/pane" || route === "DELETE /api/orchestrator/pane") {
      running = request.method === "POST";
      return pane();
    }
    return undefined;
  };
  return { handle, edits };
};

test.skipIf(!usable)(
  "an entry is marked for automated pickup with a workflow, which the save requires",
  async () => {
    const api = feedbackApi();
    const page = await open("/feedback", { handle: api.handle });
    await page.locator(".feedback-row", { hasText: FEEDBACK.description }).click();
    const detail = page.getByRole("region", { name: "Feedback details" });
    await detail.getByLabel("Automated pickup").check();
    // The mark names a workflow: a save without one is refused on the page and nothing is sent.
    await detail.getByRole("button", { name: "Save changes" }).click();
    await detail.getByText("Automated pickup needs a workflow").waitFor({ timeout: budget(5_000) });
    expect(api.edits).toEqual([]);

    await detail.getByLabel("Pickup workflow").selectOption(WORKFLOW.key);
    await detail.getByRole("button", { name: "Save changes" }).click();
    // The list marks the entry, and the filter keeps it.
    const marked = page.locator(".feedback-row .feedback-pickup-tag");
    await marked.waitFor({ timeout: budget(5_000) });
    expect(api.edits).toHaveLength(1);
    expect(api.edits[0]).toMatchObject({ pickup: { workflow: WORKFLOW.key } });
    await page.locator(".feedback-pickup-filter input").check();
    expect(await page.locator(".feedback-row").count()).toBe(1);

    // A save that leaves the mark as it is does not send it again; taking it off sends null.
    await detail.getByRole("button", { name: "Save changes" }).click();
    expect(await until(async () => api.edits.length, 2, budget(5_000), 50)).toBe(2);
    expect(api.edits[1]).not.toHaveProperty("pickup");
    await detail.getByLabel("Automated pickup").uncheck();
    await detail.getByRole("button", { name: "Save changes" }).click();
    await marked.waitFor({ state: "detached", timeout: budget(5_000) });
    expect(api.edits[2]).toMatchObject({ pickup: null });
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "the Orchestrator tab starts the workspace's orchestrator and shows its pane, owned by the workspace",
  async () => {
    const page = await open("/feedback", { handle: feedbackApi().handle });
    await page.locator(".feedback-tabs .tab", { hasText: "Orchestrator" }).click();
    const panel = page.getByRole("region", { name: "Feedback orchestrator" });
    await panel.getByText("0 of 3 working · 0 queued").waitFor({ timeout: budget(15_000) });
    // Not running: nothing to attach to, and no pane is mounted.
    expect(await page.locator(".stub-terminal").count()).toBe(0);

    await panel.getByRole("button", { name: "Start" }).click();
    const pane = page.locator(".stub-terminal");
    await pane.waitFor({ timeout: budget(5_000) });
    expect(await pane.getAttribute("data-role")).toBe("orchestrator");
    expect(await pane.getAttribute("data-workspace")).toBe("default");
    expect(await pane.getAttribute("data-change")).toBe("");
    expect(await pane.getAttribute("data-url")).toBe(ORCHESTRATOR.socket);
    expect(await pane.getAttribute("data-session")).toBe(ORCHESTRATOR.session);
    expect(await pane.getAttribute("data-visible")).toBe("true");

    // The entries stay a tab away; the pane keeps its attachment, hidden, while they show.
    await page.locator(".feedback-tabs .tab", { hasText: "Entries" }).click();
    await page
      .locator(".feedback-row", { hasText: FEEDBACK.description })
      .waitFor({ timeout: budget(5_000) });
    await page
      .locator('.stub-terminal[data-visible="false"]')
      .waitFor({ state: "attached", timeout: budget(5_000) });

    await page.locator(".feedback-tabs .tab", { hasText: "Orchestrator" }).click();
    await panel.getByRole("button", { name: "Stop" }).click();
    await pane.waitFor({ state: "detached", timeout: budget(5_000) });
    await panel.getByRole("button", { name: "Start" }).waitFor({ timeout: budget(5_000) });
  },
  budget(60_000),
);
