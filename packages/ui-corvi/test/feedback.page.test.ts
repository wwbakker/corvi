import { expect, test } from "bun:test";
import type { ChangeWireDto } from "@corvi/contracts/api";
import { PROJECT_FILE } from "@corvi/contracts/projects";
import { budget, until } from "@corvi/test-support/wait";
import { change, changePage } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import { fakeProjects } from "./page/projects.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The Feedback page's automated pickup and its Orchestrator tab, in the page: an entry is marked
 * with a workflow (which the save requires) and says when no project covers it, and the tab has the
 * caps the projects' orchestrators share and a line per project. An orchestrator itself is on its
 * project's page (`projects.page.test.ts`).
 *
 * The fake keeps one entry and the workspace's settings. What the server does with a mark is its own
 * (`tests/integration/app/orchestrator.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("feedback");

const FEEDBACK = { id: "20261201-100000-demo", description: "Demo feedback" } as const;
const WORKFLOW = { key: "workspace:feature", id: "feature", label: "Feature" } as const;
/** The fake's feedback and the orchestrators' settings, with what the page did to them. */
const feedbackApi = (): {
  readonly handle: FakeHandler;
  readonly edits: unknown[];
  readonly settingsWrites: unknown[];
  /** The bodies the page posted to convert the entry. */
  readonly converts: unknown[];
  /** Rewrite the entry as someone else would: the page hears of it with the next event. */
  readonly editElsewhere: (fields: Record<string, unknown>) => void;
  /** What the workspace's overview says besides the caps: its projects, and what none covers. */
  readonly setOverview: (fields: Record<string, unknown>) => void;
} => {
  let overview: Record<string, unknown> = {};
  const edits: unknown[] = [];
  const settingsWrites: unknown[] = [];
  const converts: unknown[] = [];
  let own: Record<string, unknown> = {};
  const settings = (): unknown => ({
    workspace: "default",
    own,
    effective: {
      maxActive: (own["maxActive"] as number | undefined) ?? 3,
      ...(own["maxOpen"] === undefined ? {} : { maxOpen: own["maxOpen"] }),
      cooldownSeconds: (own["cooldownSeconds"] as number | undefined) ?? 60,
      harnessProfile: (own["harnessProfile"] as string | undefined) ?? "builtin:pi",
    },
  });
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
  const handle: FakeHandler = (request) => {
    const route = `${request.method} ${request.path}`;
    if (route === "GET /api/feedback") return { entries: [entry] };
    if (route === "GET /api/wizard") return { steps: [], planTemplate: "# ", workflows: [WORKFLOW] };
    if (route === `PATCH /api/feedback/${FEEDBACK.id}`) {
      const edit = request.body as Record<string, unknown>;
      edits.push(edit);
      const { pickup: _before, ...unmarked } = entry;
      const { pickup: _edited, metadata, ...fields } = edit;
      const rest = {
        ...unmarked,
        ...fields,
        metadata: { ...(entry["metadata"] as object), ...(metadata as object | undefined) },
      };
      const pickup = "pickup" in edit ? edit["pickup"] : entry["pickup"];
      entry = pickup === null || pickup === undefined ? rest : { ...rest, pickup };
      return entry;
    }
    if (route === `POST /api/feedback/${FEEDBACK.id}/convert`) {
      const body = request.body as Record<string, unknown>;
      converts.push(body);
      entry = { ...entry, status: "done", convertedTo: "demo-change" };
      return {
        entry,
        changeId: "demo-change",
        ...(body["startAgent"] === true
          ? { agentStarted: false, agentProblem: "the change has no workflow for an agent to follow" }
          : {}),
      };
    }
    if (route === "GET /api/orchestrator/overview") {
      return {
        workspace: "default",
        maxActive: (own["maxActive"] as number | undefined) ?? 3,
        active: 0,
        ...(own["maxOpen"] === undefined ? {} : { maxOpen: own["maxOpen"] }),
        open: 0,
        freeSlots: 3,
        projects: [],
        uncovered: [],
        ...overview,
      };
    }
    if (route === "GET /api/orchestrator/settings") return settings();
    if (route === "PATCH /api/orchestrator/settings") {
      const patch = request.body as Record<string, unknown>;
      settingsWrites.push(patch);
      const next = { ...own };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete next[key];
        else next[key] = value;
      }
      own = next;
      return settings();
    }
    if (route === "GET /api/harness-profiles") {
      return {
        harnessProfiles: [
          { key: "builtin:pi", id: "pi", source: "builtin", label: "pi" },
          { key: "workspace:opus", id: "opus", source: "workspace", label: "Opus" },
          {
            key: "workspace:broken",
            id: "broken",
            source: "workspace",
            label: "Broken",
            problem: "unknown harness",
          },
        ],
        skipped: [],
      };
    }
    return undefined;
  };
  return {
    handle,
    edits,
    settingsWrites,
    converts,
    editElsewhere: (fields) => {
      entry = { ...entry, ...fields };
    },
    setOverview: (fields) => {
      overview = fields;
    },
  };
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
    await detail.getByLabel("Tags").fill("demo");
    await detail.getByRole("button", { name: "Save changes" }).click();
    await until(async () => api.edits.length, 2, budget(5_000), 50);
    expect(api.edits[1]).toEqual({ tags: ["demo"] });
    await detail.getByLabel("Automated pickup").uncheck();
    await detail.getByRole("button", { name: "Save changes" }).click();
    await marked.waitFor({ state: "detached", timeout: budget(5_000) });
    expect(api.edits[2]).toMatchObject({ pickup: null });
  },
  60_000,
);

test.skipIf(!usable)(
  "edits made elsewhere reach the open panel, a save sends only the user's own, and a field changed on both sides is said",
  async () => {
    const api = feedbackApi();
    const page = await open("/feedback", { handle: api.handle });
    await page.locator(".feedback-row", { hasText: FEEDBACK.description }).click();
    const detail = page.getByRole("region", { name: "Feedback details" });
    const description = detail.getByLabel("Description");
    const details = detail.getByLabel("Details / examples");
    const save = detail.getByRole("button", { name: "Save changes" });
    const notice = detail.locator(".feedback-conflict");
    await description.waitFor({ timeout: budget(5_000) });
    expect(await save.isDisabled()).toBe(true);

    // Someone else rewrites fields the user is not editing, as a merge does with the details.
    await detail.getByLabel("Tags").fill("mine");
    await detail.getByLabel("New comment").fill("Half a thought");
    api.editElsewhere({
      description: "Theirs",
      kind: "idea",
      details: "Merged from another entry",
      metadata: {
        workspace: "default",
        machine: "server",
        repositories: [{ path: "/repos/demo", location: "new", branch: { kind: "change" } }],
      },
    });
    fake().push("feedback");
    await until(async () => description.inputValue(), "Theirs", budget(5_000), 50);
    expect(await detail.getByLabel("Kind").inputValue()).toBe("idea");
    expect(await details.inputValue()).toBe("Merged from another entry");
    expect(await detail.getByLabel("Machine").inputValue()).toBe("server");
    // What the user had typed is still there, and is all the save sends.
    expect(await detail.getByLabel("New comment").inputValue()).toBe("Half a thought");
    expect(await notice.count()).toBe(0);
    await save.click();
    await until(async () => api.edits.length, 1, budget(5_000), 50);
    expect(api.edits[0]).toEqual({ tags: ["mine"] });
    await until(async () => save.isDisabled(), true, budget(5_000), 50);

    // A merge rewrites the details while a description is unsaved: both stand.
    await description.fill("Mine");
    api.editElsewhere({ details: "Merged from a third entry" });
    fake().push("feedback");
    await until(async () => details.inputValue(), "Merged from a third entry", budget(5_000), 50);
    expect(await description.inputValue()).toBe("Mine");
    expect(await notice.count()).toBe(0);

    // The same field on both sides: the panel keeps the user's and says so; discarding takes theirs.
    api.editElsewhere({ description: "Theirs again" });
    fake().push("feedback");
    await notice.waitFor({ timeout: budget(5_000) });
    expect(await notice.textContent()).toContain("Description");
    expect(await description.inputValue()).toBe("Mine");
    await notice.getByRole("button", { name: "Discard my edit" }).click();
    await notice.waitFor({ state: "detached", timeout: budget(5_000) });
    expect(await description.inputValue()).toBe("Theirs again");
    expect(await save.isDisabled()).toBe(true);

    // Saving over it is the other way out.
    await description.fill("Mine after all");
    api.editElsewhere({ description: "Theirs once more" });
    fake().push("feedback");
    await notice.waitFor({ timeout: budget(5_000) });
    await save.click();
    await notice.waitFor({ state: "detached", timeout: budget(5_000) });
    expect(api.edits[1]).toEqual({ description: "Mine after all" });
    expect(await description.inputValue()).toBe("Mine after all");
  },
  60_000,
);

test.skipIf(!usable)(
  "a convert can start an agent on the workflow, and an agent that did not start is said with the change kept",
  async () => {
    const api = feedbackApi();
    const page = await open("/feedback", { handle: api.handle });
    await page.locator(".feedback-row", { hasText: FEEDBACK.description }).click();
    const detail = page.getByRole("region", { name: "Feedback details" });
    // Off at first: a plain convert.
    expect(await detail.getByLabel("Start agent").isChecked()).toBe(false);
    await detail.getByRole("button", { name: "Convert to change" }).waitFor({ timeout: budget(5_000) });

    await detail.getByLabel("Start agent").check();
    await detail.getByRole("button", { name: "Convert and start agent" }).click();
    // The fake's agent cannot start: the page stays on the entry, says why, and opens the change.
    await detail.getByText("its agent did not start").waitFor({ timeout: budget(5_000) });
    expect(api.converts).toEqual([{ startAgent: true }]);
    await detail.getByRole("button", { name: "Open change demo-change" }).waitFor({ timeout: budget(5_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "the convert's agent box starts on the choice last made in the workspace",
  async () => {
    const page = await open(
      "/feedback",
      { handle: feedbackApi().handle },
      {
        init: () => {
          // The page's workspace, named or not ("All work").
          document.cookie = "corvi:start-agent:convert:default=1; path=/";
          document.cookie = "corvi:start-agent:convert:=1; path=/";
        },
      },
    );
    await page.locator(".feedback-row", { hasText: FEEDBACK.description }).click();
    const detail = page.getByRole("region", { name: "Feedback details" });
    await detail.getByRole("button", { name: "Convert and start agent" }).waitFor({ timeout: budget(5_000) });
    expect(await detail.getByLabel("Start agent").isChecked()).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "the Orchestrator tab edits the caps the projects share, and leads to each project's orchestrator",
  async () => {
    const api = feedbackApi();
    const projects = fakeProjects();
    projects.add("search", { title: "Search" });
    api.setOverview({
      projects: [
        { project: "search", title: "Search", running: true, agentStatus: "waiting", queued: 2, open: 1 },
        { project: "docs", title: "Docs", running: false, queued: 0, open: 0 },
      ],
    });
    const page = await open("/feedback", {
      handle: (request) => api.handle(request) ?? projects.handle(request),
    });
    await page.locator(".feedback-tabs .tab", { hasText: "Orchestrator" }).click();
    const panel = page.getByRole("region", { name: "Feedback orchestrators" });
    await panel.getByText("0 of 3 working · 2 queued").waitFor({ timeout: budget(15_000) });

    // The caps: a value is the workspace's own, and the summary follows it.
    const working = panel.getByLabel("Working at once");
    await working.fill("2");
    await working.press("Enter");
    await panel.getByText("0 of 2 working · 2 queued").waitFor({ timeout: budget(5_000) });
    const openCap = panel.getByLabel("Open at most");
    expect(await openCap.getAttribute("placeholder")).toBe("no limit");
    await openCap.fill("4");
    await openCap.press("Enter");
    await panel.getByText("0 of 2 working · 0 of 4 open · 2 queued").waitFor({ timeout: budget(5_000) });
    // Emptied, it inherits again: null takes the workspace's value away.
    await openCap.fill("");
    await openCap.press("Enter");
    await panel.getByText("0 of 2 working · 2 queued").waitFor({ timeout: budget(5_000) });

    const profile = panel.getByLabel("Harness profile");
    expect(await profile.locator("option").first().textContent()).toBe("Default (builtin:pi)");
    // A profile that would fail at Start is shown with its problem, and cannot be chosen.
    const broken = profile.locator('option[value="workspace:broken"]');
    expect(await broken.textContent()).toBe("Broken (workspace) — unknown harness");
    expect(await broken.isDisabled()).toBe(true);
    await profile.selectOption("workspace:opus");
    await until(async () => api.settingsWrites.length, 4, budget(5_000), 50);
    // Zero is a cooldown, not an empty field: it is written as 0.
    const cooldown = panel.getByLabel("Cooldown (s)");
    expect(await cooldown.getAttribute("placeholder")).toBe("60");
    await cooldown.fill("0");
    await cooldown.press("Enter");
    await until(async () => api.settingsWrites.length, 5, budget(5_000), 50);
    expect(api.settingsWrites).toEqual([
      { maxActive: 2 },
      { maxOpen: 4 },
      { maxOpen: null },
      { harnessProfile: "workspace:opus" },
      { cooldownSeconds: 0 },
    ]);

    // A line per project says how its orchestrator stands, and opens it.
    const lines = panel.locator(".feedback-orchestrated-row");
    expect((await lines.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim())).toEqual([
      "waiting Search 2 queued · 1 open",
      "not running Docs 0 queued · 0 open",
    ]);
    await lines.first().click();
    await page.waitForURL("**/projects/default/search/orchestrator");
    await page
      .getByRole("region", { name: "Feedback orchestrator", exact: true })
      .waitFor({ timeout: budget(5_000) });
  },
  60_000,
);

test.skipIf(!usable)("a marked entry no project covers says so, until one does", async () => {
  const api = feedbackApi();
  api.editElsewhere({ pickup: { workflow: WORKFLOW.key } });
  api.setOverview({ uncovered: [FEEDBACK.id] });
  const page = await open("/feedback", { handle: api.handle });
  const row = page.locator(".feedback-row", { hasText: FEEDBACK.description });
  const mark = row.locator(".feedback-uncovered-tag");
  await mark.waitFor({ timeout: budget(10_000) });
  await row.click();
  await page
    .getByRole("region", { name: "Feedback details" })
    .getByText("No project has all of this entry's repositories")
    .waitFor({ timeout: budget(5_000) });
  // A project was given its repository.
  api.setOverview({});
  fake().push("projects");
  await mark.waitFor({ state: "detached", timeout: budget(5_000) });
});

test.skipIf(!usable)(
  "an entry no project covers is put in one, or in a new one, from where it says so",
  async () => {
    const api = feedbackApi();
    api.editElsewhere({ pickup: { workflow: WORKFLOW.key } });
    const projects = fakeProjects();
    projects.add("search", { title: "Search", repositories: ["/repos/search"] });
    // What the server works out from the projects' lists.
    const cover = (): void =>
      api.setOverview({ uncovered: projects.covers("/repos/demo") ? [] : [FEEDBACK.id] });
    cover();
    const page = await open("/feedback", {
      handle: async (request) => {
        const answered = (await api.handle(request)) ?? (await projects.handle(request));
        if (request.method !== "GET" && request.path.startsWith("/api/projects")) {
          cover();
          fake().push("projects");
        }
        return answered;
      },
    });
    await page.locator(".feedback-row", { hasText: FEEDBACK.description }).click();
    const mark = page.locator(".feedback-uncovered-tag");
    const add = page.getByRole("button", { name: "Add to a project…" });
    await add.click();
    const dialog = page.getByRole("dialog", { name: "Add to a project" });
    await dialog.getByRole("combobox").selectOption("search");
    await dialog.getByText("It gets demo.").waitFor({ timeout: budget(5_000) });
    await dialog.getByRole("button", { name: /^Add/ }).click();
    await mark.waitFor({ state: "detached", timeout: budget(5_000) });
    await add.waitFor({ state: "detached", timeout: budget(5_000) });
    expect(projects.text("search", PROJECT_FILE)).toContain("- /repos/search\n  - /repos/demo");

    // The project loses it again, and a new one starts with it.
    projects.add("search", { title: "Search", repositories: ["/repos/search"] });
    cover();
    fake().push("projects");
    await add.click();
    await dialog.getByRole("button", { name: "New project…" }).click();
    const making = page.getByRole("dialog", { name: "New project" });
    await making.getByLabel("Title").fill("Demo things");
    await making.getByRole("button", { name: /Create project/ }).click();
    await mark.waitFor({ state: "detached", timeout: budget(5_000) });
    expect(projects.text("demo-things", PROJECT_FILE)).toContain("- /repos/demo");
  },
);

/** Two entries that report the same thing, and what the page asked of them. */
const twoEntriesApi = (): {
  readonly handle: FakeHandler;
  readonly merges: unknown[];
  readonly comments: unknown[];
} => {
  const merges: unknown[] = [];
  const comments: unknown[] = [];
  const base = {
    kind: "issue",
    status: "open",
    source: "user",
    tags: [],
    images: [],
    comments: [] as unknown[],
    metadata: {
      workspace: "default",
      repositories: [{ path: "/repos/demo", location: "new", branch: { kind: "change" } }],
    },
    updatedAt: "2026-12-01T10:00:00.000Z",
  };
  let entries: Record<string, unknown>[] = [
    {
      ...base,
      id: "20261201-110000-aaaa",
      description: "Search is slow",
      createdAt: "2026-12-01T11:00:00.000Z",
    },
    {
      ...base,
      id: "20261201-100000-bbbb",
      source: "agent",
      description: "Search lags on big lists",
      createdAt: "2026-12-01T10:00:00.000Z",
    },
    {
      ...base,
      id: "20261201-090000-cccc",
      kind: "idea",
      description: "Dark mode for dialogs",
      comments: [
        {
          id: "20261201-093000-note",
          source: "agent",
          agent: "claude",
          text: "One dialog is left",
          status: "open",
          createdAt: "2026-12-01T09:30:00.000Z",
        },
      ],
      createdAt: "2026-12-01T09:00:00.000Z",
    },
  ];
  const byId = (id: string): Record<string, unknown> => entries.find((one) => one["id"] === id)!;
  const replace = (next: Record<string, unknown>): Record<string, unknown> => {
    entries = entries.map((one) => (one["id"] === next["id"] ? next : one));
    return next;
  };
  const handle: FakeHandler = (request) => {
    const route = `${request.method} ${request.path}`;
    if (route === "GET /api/feedback") return { entries };
    if (route === "GET /api/wizard") return { steps: [], planTemplate: "# ", workflows: [WORKFLOW] };
    const patch = /^PATCH \/api\/feedback\/([^/]+)$/.exec(route);
    if (patch) {
      // The metadata stays as it is: what this test edits is the pickup mark.
      const { metadata: _metadata, ...edit } = request.body as Record<string, unknown>;
      return replace({ ...byId(patch[1]!), ...edit });
    }
    const comment = /^POST \/api\/feedback\/([^/]+)\/comments$/.exec(route);
    if (comment) {
      comments.push(request.body);
      const entry = byId(comment[1]!);
      const text = (request.body as { text: string }).text;
      return replace({
        ...entry,
        comments: [
          ...(entry["comments"] as unknown[]),
          { id: `c${comments.length}`, source: "user", text, createdAt: "2026-12-01T12:00:00.000Z" },
        ],
      });
    }
    const merge = /^POST \/api\/feedback\/([^/]+)\/merge$/.exec(route);
    if (merge) {
      merges.push({ target: merge[1], ...(request.body as object) });
      const sources = (request.body as { sources: string[] }).sources;
      for (const id of sources) replace({ ...byId(id), status: "done", mergedInto: merge[1] });
      return { entry: replace({ ...byId(merge[1]!), details: "merged" }), merged: sources };
    }
    return undefined;
  };
  return { handle, merges, comments };
};

test.skipIf(!usable)(
  "search and source filter the list, a comment is posted, another entry is merged in, and the pickup workflow is remembered",
  async () => {
    const api = twoEntriesApi();
    const page = await open("/feedback", { handle: api.handle });
    const rows = page.locator(".feedback-row");
    await rows.first().waitFor({ timeout: budget(15_000) });
    expect(await rows.count()).toBe(3);

    // Search reads the statement, case ignored; the source filter narrows by who wrote it.
    await page.getByLabel("Search feedback").fill("BIG LISTS");
    await until(async () => rows.count(), 1, budget(5_000), 50);
    await page.getByLabel("Search feedback").fill("");
    await page.getByLabel("Filter by source").selectOption("agent");
    await until(async () => rows.count(), 1, budget(5_000), 50);
    expect(await rows.first().textContent()).toContain("Search lags on big lists");
    await page.getByLabel("Filter by source").selectOption("all");
    await until(async () => rows.count(), 3, budget(5_000), 50);

    // A comment, posted with Ctrl+Enter.
    await rows.filter({ hasText: "Search is slow" }).click();
    const detail = page.getByRole("region", { name: "Feedback details" });
    const box = detail.getByLabel("New comment");
    await box.fill("Same as the agent's");
    await box.press("Control+Enter");
    await detail
      .locator(".feedback-comment", { hasText: "Same as the agent's" })
      .waitFor({ timeout: budget(5_000) });
    expect(api.comments).toEqual([{ text: "Same as the agent's", source: "user" }]);
    expect(await box.inputValue()).toBe("");

    // Merge the other entry into this one.
    await detail.getByRole("button", { name: "Merge into this…" }).click();
    const dialog = page.getByRole("dialog", { name: "Merge feedback" });
    // Only open entries are offered until a search looks further; this one is picked.
    expect(await dialog.getByRole("checkbox").count()).toBe(2);
    await dialog.locator("label", { hasText: "Search lags on big lists" }).getByRole("checkbox").check();
    await dialog.getByRole("button", { name: /Merge 1/ }).click();
    await dialog.waitFor({ state: "detached", timeout: budget(5_000) });
    expect(api.merges).toEqual([{ target: "20261201-110000-aaaa", sources: ["20261201-100000-bbbb"] }]);
    // The source is done now: the open list no longer shows it.
    await until(async () => rows.count(), 2, budget(5_000), 50);

    // Pickup saved with a workflow; the next entry marked proposes the same one.
    await detail.getByLabel("Automated pickup").check();
    await detail.getByLabel("Pickup workflow").selectOption(WORKFLOW.key);
    await detail.getByRole("button", { name: "Save changes" }).click();
    await page.locator(".feedback-row .feedback-pickup-tag").waitFor({ timeout: budget(5_000) });
    await rows.filter({ hasText: "Dark mode for dialogs" }).click();
    const next = page.getByRole("region", { name: "Feedback details" });
    await next.locator("h3", { hasText: "20261201-090000-cccc" }).waitFor({ timeout: budget(5_000) });
    // A note given with a status says which.
    const noted = next.locator(".feedback-comment", { hasText: "One dialog is left" });
    expect(await noted.locator(".feedback-comment-head").textContent()).toContain("marked open");
    await next.getByLabel("Automated pickup").check();
    expect(await next.getByLabel("Pickup workflow").inputValue()).toBe(WORKFLOW.key);

    // The entry merged away says where it went, and cannot be marked any more.
    await page.locator(".feedback-filter-group button", { hasText: "all" }).click();
    await rows.filter({ hasText: "Search lags on big lists" }).click();
    const merged = page.getByRole("region", { name: "Feedback details" });
    await merged.getByText("Merged into").waitFor({ timeout: budget(5_000) });
    expect(await merged.getByLabel("Automated pickup").isDisabled()).toBe(true);
  },
  60_000,
);

/** Six recent repositories, one more than the forms offer; the second is the entries' own. */
const RECENT = ["alpha", "demo", "gamma", "delta", "epsilon", "zeta"].map((name) => ({
  path: `/repos/${name}`,
  name,
  isRepo: true,
}));

/** `twoEntriesApi` with recent repositories, recording the reads, the entries made and the saves. */
const recentApi = (
  answer: () => unknown = () => ({ entries: RECENT }),
): {
  readonly handle: FakeHandler;
  readonly reads: () => number;
  readonly created: Record<string, unknown>[];
  readonly saved: Record<string, unknown>[];
} => {
  const entries = twoEntriesApi();
  const created: Record<string, unknown>[] = [];
  const saved: Record<string, unknown>[] = [];
  let reads = 0;
  const handle: FakeHandler = (request) => {
    if (request.path === "/api/repos/recent") {
      reads += 1;
      return answer();
    }
    if (request.method === "POST" && request.path === "/api/feedback") {
      const body = request.body as Record<string, unknown>;
      created.push(body);
      return {
        id: "20261201-120000-dddd",
        kind: body["kind"],
        status: "open",
        source: "user",
        description: body["description"],
        tags: [],
        images: [],
        metadata: { workspace: "default", repositories: body["repositories"] },
        createdAt: "2026-12-01T12:00:00.000Z",
        updatedAt: "2026-12-01T12:00:00.000Z",
      };
    }
    if (request.method === "PATCH") saved.push(request.body as Record<string, unknown>);
    return entries.handle(request);
  };
  return { handle, reads: () => reads, created, saved };
};

const asAdded = (name: string): unknown => ({
  path: `/repos/${name}`,
  location: "new",
  branch: { kind: "change" },
});

test.skipIf(!usable)(
  "the new-feedback dialog offers five recent repositories, and a clicked one is in the entry",
  async () => {
    const api = recentApi();
    const page = await open("/feedback", { handle: api.handle });
    await page.locator(".feedback-page").getByRole("button", { name: "New", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New feedback" });
    const strip = dialog.getByRole("group", { name: "Recent repositories" });
    await strip.waitFor({ timeout: budget(5_000) });
    expect(await strip.getByRole("button").allInnerTexts()).toEqual([
      "alpha",
      "demo",
      "gamma",
      "delta",
      "epsilon",
    ]);

    await dialog.getByLabel("Description").fill("One click");
    const gamma = strip.getByRole("button", { name: "gamma" });
    await gamma.click();
    await dialog.locator(".picked-repos li", { hasText: "gamma" }).waitFor({ timeout: budget(5_000) });
    expect(await gamma.getAttribute("aria-disabled")).toBe("true");
    expect(await gamma.innerText()).toContain("✓");

    // The chip keeps the keyboard, so pressing it again does nothing and Ctrl+Enter still adds.
    await page.keyboard.press("Enter");
    expect(await dialog.locator(".picked-repos li").count()).toBe(1);
    await page.keyboard.press("Control+Enter");
    await dialog.waitFor({ state: "detached", timeout: budget(5_000) });
    expect(api.created).toHaveLength(1);
    expect(api.created[0]).toMatchObject({ description: "One click", repositories: [asAdded("gamma")] });
  },
  60_000,
);

test.skipIf(!usable)(
  "a click on an added chip is no edit: the repositories keep following the picked change",
  async () => {
    const using = (id: string, repository: string): ChangeWireDto => ({
      ...change,
      id,
      title: id,
      checkouts: [{ path: `/repos/${repository}`, location: "new", branch: { kind: "change" } }],
    });
    const page = await open("/feedback", {
      handle: recentApi().handle,
      answers: {
        "/api/changes": [using("first", "alpha"), using("second", "gamma")],
        ...changePage("first", "first"),
        ...changePage("second", "second"),
      },
    });
    await page.locator(".feedback-page").getByRole("button", { name: "New", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New feedback" });
    const strip = dialog.getByRole("group", { name: "Recent repositories" });
    const picked = async (): Promise<string> =>
      (await dialog.locator(".picked-repos .name").allInnerTexts()).join();

    await dialog.getByLabel("Change", { exact: true }).selectOption("first");
    await until(picked, "alpha", budget(5_000), 50);
    // Forced: Playwright waits for an `aria-disabled` button to be enabled, a person does not.
    await strip.getByRole("button", { name: "alpha" }).click({ force: true });
    await dialog.getByLabel("Change", { exact: true }).selectOption("second");
    await until(picked, "gamma", budget(5_000), 50);

    // A chip that adds one is an edit: from then on the repositories are yours.
    await strip.getByRole("button", { name: "delta" }).click();
    await until(picked, "gamma,delta", budget(5_000), 50);
    await dialog.getByLabel("Change", { exact: true }).selectOption("first");
    expect(await picked()).toBe("gamma,delta");
  },
  60_000,
);

test.skipIf(!usable)(
  "the detail panel offers the recent repositories, read once for every entry, and saves a clicked one",
  async () => {
    const api = recentApi();
    const page = await open("/feedback", { handle: api.handle });
    const rows = page.locator(".feedback-row");
    await rows.filter({ hasText: "Search is slow" }).click();
    const detail = page.getByRole("region", { name: "Feedback details" });
    const strip = detail.getByRole("group", { name: "Recent repositories" });
    await strip.waitFor({ timeout: budget(5_000) });
    // The entry's own repository is marked from the start.
    expect(await strip.getByRole("button", { name: "demo" }).getAttribute("aria-disabled")).toBe("true");
    const reads = api.reads();

    await rows.filter({ hasText: "Dark mode for dialogs" }).click();
    await detail.locator("h3", { hasText: "20261201-090000-cccc" }).waitFor({ timeout: budget(5_000) });
    await strip.getByRole("button", { name: "alpha" }).click();
    await detail.getByRole("button", { name: "Save changes" }).click();
    await until(async () => api.saved.length, 1, budget(5_000), 50);
    expect(api.saved[0]).toMatchObject({
      metadata: { repositories: [asAdded("demo"), asAdded("alpha")] },
    });
    expect(api.reads()).toBe(reads);
  },
  60_000,
);

test.skipIf(!usable)(
  "the new-feedback dialog has no recent strip, and no error, when there is nothing to offer",
  async () => {
    for (const answer of [
      (): unknown => ({ entries: [] }),
      (): unknown => Response.json({ error: "unavailable" }, { status: 500 }),
    ]) {
      const api = recentApi(answer);
      // From the sidebar, away from the Feedback page: the dialog is then the only one that reads them.
      const page = await open("/", { handle: api.handle });
      await page.getByRole("button", { name: "New feedback", exact: true }).click();
      // An absence means something once every read was answered and the page has drawn the answer.
      const answered = (): Promise<number> =>
        page.evaluate(
          () =>
            performance
              .getEntriesByType("resource")
              .filter((one) => new URL(one.name).pathname === "/api/repos/recent").length,
        );
      await until(async () => api.reads() > 0 && (await answered()) === api.reads(), true, budget(5_000), 50);
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      const dialog = page.getByRole("dialog", { name: "New feedback" });
      expect(await dialog.getByRole("group", { name: "Recent repositories" }).count()).toBe(0);
      expect(await dialog.locator(".error-banner").count()).toBe(0);
    }
  },
  60_000,
);
