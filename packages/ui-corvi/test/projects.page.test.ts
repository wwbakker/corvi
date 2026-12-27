import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { ChangeWireDto } from "@corvi/contracts/api";
import { PROJECT_FILE } from "@corvi/contracts/projects";
import { budget, until } from "@corvi/test-support/wait";
import { change } from "./page/answers.ts";
import { fakeChanges } from "./page/changes.ts";
import { editorLoaded, fillEditor } from "./page/editor.ts";
import { usePageHarness } from "./page/harness.ts";
import { fakeProjects, type FakeProjects } from "./page/projects.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The Projects page and a project's page: making one, its record and its files, its terminals, its
 * schedules, its orchestrator, and the changes that belong to it, from both sides. The fake keeps the projects
 * (`page/projects.ts`); what the server does with them is its own (`apps/server/test/projects.test.ts`,
 * `projectHistory.test.ts`, `projectTerminals.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("projects");

const REPO = "/repos/search";

const withProject = (): FakeProjects => {
  const projects = fakeProjects();
  projects.add("search", { title: "Search", repositories: [REPO] }, "What search is about.\n");
  return projects;
};

const both =
  (...handlers: readonly FakeHandler[]): FakeHandler =>
  async (request) => {
    for (const handle of handlers) {
      const answered = await handle(request);
      if (answered !== undefined) return answered;
    }
    return undefined;
  };

const openView = (page: Page, name: string): Promise<void> =>
  page.getByLabel("Project views").getByRole("button", { name }).click();

test.skipIf(!usable)(
  "a project is made with a title and repositories, and opens on its overview",
  async () => {
    const projects = fakeProjects();
    const page = await open("/", {
      answers: { "/api/repos/recent": { entries: [{ path: REPO, name: "search", isRepo: true }] } },
      handle: projects.handle,
    });
    await page.locator(".sidebar button.entry", { hasText: "Projects" }).click();
    await page.getByText("No projects yet.").waitFor({ timeout: budget(10_000) });
    await page.getByRole("button", { name: "New project" }).click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    expect(await dialog.getByRole("button", { name: /Create project/ }).isDisabled()).toBe(true);
    await dialog.getByLabel("Title").fill("Search engine");
    await dialog
      .getByRole("button", { name: /search/ })
      .first()
      .click();
    await dialog.getByRole("button", { name: /Create project/ }).click();
    await page.waitForURL("**/projects/default/search-engine");
    await page.getByRole("heading", { name: "Search engine" }).waitFor({ timeout: budget(5_000) });
    const create = fake().requests.find((r) => r.method === "POST" && r.path === "/api/projects");
    expect(create?.body).toEqual({ title: "Search engine", repositories: [REPO] });
    await until(async () => page.title(), "Search engine", budget(5_000), 50);

    // It is in the list, and opens from there.
    await page.locator(".sidebar button.entry", { hasText: "Projects" }).click();
    await page.locator("button.project-row", { hasText: "Search engine" }).click();
    await page.waitForURL("**/projects/default/search-engine");
  },
  60_000,
);

test.skipIf(!usable)(
  "what is typed in the overview is saved, also when the page is left at once, and an edit of the record goes with it",
  async () => {
    const projects = withProject();
    const page = await open("/projects/default/search", {
      answers: { "/api/repos/recent": { entries: [{ path: "/repos/docs", name: "docs", isRepo: true }] } },
      handle: projects.handle,
    });
    const about = page.locator(".project-about");
    await about.getByText("What search is about.").waitFor({ timeout: budget(10_000) });
    await about
      .getByRole("button", { name: /Edit|Source|Text/ })
      .first()
      .click();
    const editor = about.locator(".cm-editor");
    await editorLoaded(editor);
    await editor.locator(".cm-line", { hasText: "What search is about." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" And more.");
    // Left before the save's delay is over: what was typed goes with the leaving.
    await page.locator(".sidebar button.entry", { hasText: "Projects" }).click();
    await until(
      async () => projects.text("search", PROJECT_FILE)?.includes("about. And more.") ?? false,
      true,
      budget(5_000),
      50,
    );

    // An edit of the record straight after typing: the text is saved first, and neither undoes the other.
    await page.locator("button.project-row", { hasText: "Search" }).click();
    await editorLoaded(editor);
    await editor.locator(".cm-line", { hasText: "And more." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Typed last.");
    await page.locator(".project-facts").getByRole("button", { name: "docs", exact: true }).click();
    await until(
      async () => projects.text("search", PROJECT_FILE)?.includes("- /repos/docs") ?? false,
      true,
      budget(5_000),
      50,
    );
    await editor.getByText("/repos/docs").waitFor({ timeout: budget(5_000) });
    expect(projects.text("search", PROJECT_FILE)).toContain("And more. Typed last.");
    expect(await page.locator(".stale-banner").count()).toBe(0);
    await page.locator(".sidebar button.entry", { hasText: "Projects" }).click();

    // Archiving is asked, and keeps the text; an archived project is read, not changed.
    await page.locator("button.project-row", { hasText: "Search" }).click();
    await page.getByRole("button", { name: "Archive…" }).click();
    await page
      .getByRole("dialog", { name: "Archive the project" })
      .getByRole("button", { name: /Archive/ })
      .click();
    await page.locator(".change-bar .badge", { hasText: "archived" }).waitFor({ timeout: budget(5_000) });
    expect(projects.text("search", PROJECT_FILE)).toContain("archived: true");
    expect(projects.text("search", PROJECT_FILE)).toContain("about. And more.");
    expect(await page.getByRole("button", { name: "New change" }).isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Take out of the archive" }).click();
    await page.locator(".change-bar .badge").waitFor({ state: "detached", timeout: budget(5_000) });
    expect(projects.text("search", PROJECT_FILE)).not.toContain("archived");
  },
  60_000,
);

test.skipIf(!usable)(
  "the Files view edits a file of the project's folder, and PROJECT.md stays where it is",
  async () => {
    const projects = withProject();
    projects.write("search", "notes/plan.md", "First.\n");
    const page = await open("/projects/default/search/files", { handle: projects.handle });
    // The record opens first. It can be edited, not renamed or deleted.
    const heading = page.locator(".diff-pane");
    await heading
      .getByText(PROJECT_FILE)
      .first()
      .waitFor({ timeout: budget(10_000) });
    expect(await heading.getByRole("button", { name: "Delete" }).count()).toBe(0);

    await page.getByRole("treeitem", { name: /notes/ }).click();
    await page.getByRole("treeitem", { name: /plan\.md/ }).click();
    const editor = page.locator(".diff-pane .cm-editor");
    await editorLoaded(editor);
    await fillEditor(editor, "Second.");
    // Leaving the view writes what was typed.
    await openView(page, "Overview");
    await until(async () => projects.text("search", "notes/plan.md"), "Second.", budget(5_000), 50);

    // Coming back finds the file and the folder as they were left.
    await openView(page, "Files");
    await page.getByRole("treeitem", { name: /plan\.md/ }).waitFor({ timeout: budget(5_000) });
    await editorLoaded(editor);
    expect(await editor.locator(".cm-content").textContent()).toContain("Second.");
  },
  60_000,
);

test.skipIf(!usable)(
  "a project has terminal tabs: one is opened, another shown, and the page comes back to them",
  async () => {
    const projects = withProject();
    projects.openWindow("search", "notes shell");
    const page = await open("/projects/default/search", { handle: projects.handle });
    const pane = page.locator(".change-main .stub-terminal");
    await pane.waitFor({ timeout: budget(10_000) });
    expect(await pane.getAttribute("data-role")).toBe("project");
    expect(await pane.getAttribute("data-workspace")).toBe("default");
    expect(await pane.getAttribute("data-project")).toBe("search");
    await until(
      () => pane.getAttribute("data-url"),
      "/api/projects/default/search/terminal/socket",
      budget(5_000),
      50,
    );
    const first = await pane.getAttribute("data-session");

    await page.getByRole("button", { name: "new terminal" }).click();
    const dialog = page.getByRole("dialog", { name: "new terminal" });
    // A web page is a change's.
    expect(await dialog.getByRole("radio", { name: /Web/ }).count()).toBe(0);
    await dialog.getByRole("button", { name: "Open shell" }).click();
    await dialog.waitFor({ state: "hidden" });
    const tabs = page.locator(".change-tabs .window-tab:not(.new)");
    await until(async () => tabs.count(), 2, budget(5_000), 50);
    await until(async () => (await pane.getAttribute("data-session")) !== first, true, budget(5_000), 50);

    await tabs.first().click();
    await until(() => pane.getAttribute("data-session"), first, budget(5_000), 50);
    await page.reload();
    await until(async () => tabs.count(), 2, budget(10_000), 50);
  },
  60_000,
);

test.skipIf(!usable)(
  "picking up feedback opens the project's agent as a terminal beside the view, and can be asked again",
  async () => {
    const projects = withProject();
    const page = await open("/projects/default/search/orchestrator", { handle: projects.handle });
    const panel = page.getByRole("region", { name: "Feedback orchestrator", exact: true });
    await panel.getByText("0 of 3 working · 0 queued").waitFor({ timeout: budget(15_000) });
    expect(await panel.getByRole("button", { name: "Open terminal" }).count()).toBe(0);

    await panel.getByRole("button", { name: "Start" }).click();
    // A terminal of the project like any other.
    const tab = page.locator(".change-tabs .window-tab", { hasText: "Project agent" });
    await tab.waitFor({ timeout: budget(10_000) });
    const pane = page.locator(".change-main .stub-terminal");
    await pane.waitFor({ timeout: budget(5_000) });
    expect(await pane.getAttribute("data-role")).toBe("project");
    expect(projects.prompts()).toBe(1);

    await panel.getByRole("button", { name: "Pick up again" }).click();
    await until(async () => projects.prompts(), 2, budget(5_000), 50);
    expect(await tab.count()).toBe(1);
    await panel.getByRole("button", { name: "Open terminal" }).waitFor({ timeout: budget(5_000) });

    // A change whose agent stopped but which still holds its slot says so, and one of the user's own
    // that holds a slot is listed as theirs.
    projects.status({
      changes: [
        {
          changeId: "c-1",
          entryId: "e-1",
          title: "Started change",
          state: "working",
          coolingUntil: "2026-12-01T10:01:00.000Z",
        },
      ],
      others: [{ changeId: "c-mine", title: "My own change" }],
    });
    const row = panel.locator(".feedback-orchestrated-row", { hasText: "Started change" });
    await row.locator(".tag", { hasText: "cooling down" }).waitFor({ timeout: budget(10_000) });
    const mine = panel
      .locator('[aria-label="Your changes that hold a working slot"]')
      .locator(".feedback-orchestrated-row", { hasText: "My own change" });
    await mine.locator(".tag", { hasText: "yours" }).waitFor({ timeout: budget(10_000) });
  },
  60_000,
);

/** A create of a change, with the bodies the page posted. */
const creates = (): { readonly handle: FakeHandler; readonly bodies: Record<string, unknown>[] } => {
  const bodies: Record<string, unknown>[] = [];
  return {
    bodies,
    handle: ({ method, path, body }) => {
      if (method !== "POST" || path !== "/api/changes") return undefined;
      bodies.push(body as Record<string, unknown>);
      return undefined;
    },
  };
};

test.skipIf(!usable)(
  "New change starts an idea in the project on its repositories, and a draft already begun keeps what it has",
  async () => {
    const projects = withProject();
    const api = creates();
    const page = await open("/projects/default/search", {
      handle: both(projects.handle, api.handle, fakeChanges([]).handle),
    });
    await page.getByRole("button", { name: "New change" }).click();
    const select = page.getByLabel("new change project");
    await until(() => select.inputValue(), "search", budget(10_000), 50);
    const repositories = page.locator(".wizard .name", { hasText: "search" });
    await repositories.first().waitFor({ timeout: budget(5_000) });
    expect(await repositories.count()).toBe(1);
    await page.getByLabel("Change id").fill("faster-search");

    // Out of the project again, and back in through its page: the repository is there once.
    await select.selectOption("");
    await page.locator(".sidebar button.entry", { hasText: "Projects" }).click();
    await page.locator("button.project-row", { hasText: "Search" }).click();
    await page.getByRole("button", { name: "New change" }).click();
    await until(() => select.inputValue(), "search", budget(5_000), 50);
    expect(await repositories.count()).toBe(1);
    expect(await page.getByLabel("Change id").inputValue()).toBe("faster-search");

    const create = page.getByRole("button", { name: /Create idea/ });
    await until(async () => create.isEnabled(), true, budget(10_000), 50);
    await create.click();
    await until(async () => api.bodies.length, 1, budget(5_000), 50);
    expect(api.bodies[0]).toMatchObject({ project: "search", checkouts: [{ path: REPO, location: "new" }] });
  },
  60_000,
);

test.skipIf(!usable)(
  "a change names its project, moves to another and out, and the project lists its changes",
  async () => {
    const projects = withProject();
    projects.add("docs", { title: "Docs" });
    projects.add("old", { title: "Old one", archived: true });
    let record: ChangeWireDto = { ...change, project: "search" };
    const moves: unknown[] = [];
    const page = await open(`/changes/${change.id}`, {
      handle: both((request) => {
        const route = `${request.method} ${request.path}`;
        if (route === "GET /api/changes") return [record];
        if (route === `GET /api/changes/${change.id}`) return record;
        if (route !== `PATCH /api/changes/${change.id}`) return undefined;
        moves.push(request.body);
        const { project } = request.body as { readonly project: string | null };
        const { project: _before, ...rest } = record;
        record = project === null ? rest : { ...rest, project };
        return record;
      }, projects.handle),
    });
    const link = page.locator(".change-project");
    await link.waitFor({ timeout: budget(10_000) });
    expect(await link.textContent()).toContain("Search");

    const move = async (item: string, to: string): Promise<void> => {
      await page.locator(".change-chrome").getByRole("button", { name: "Actions" }).click();
      await page
        .getByRole("menuitem", { name: item })
        .or(page.getByRole("button", { name: item }))
        .click();
      const dialog = page.getByRole("dialog", { name: "The change's project" });
      // An archived project takes no change.
      expect(await dialog.locator("option", { hasText: "Old one" }).count()).toBe(0);
      await dialog.getByRole("combobox").selectOption(to);
      await dialog.getByRole("button", { name: /OK/ }).click();
      await dialog.waitFor({ state: "detached", timeout: budget(5_000) });
    };
    await move("Move to another project…", "docs");
    await until(async () => link.textContent(), "projectDocs", budget(5_000), 50);
    await move("Move to another project…", "");
    await link.waitFor({ state: "detached", timeout: budget(5_000) });
    await move("Put in a project…", "search");
    expect(moves).toEqual([{ project: "docs" }, { project: null }, { project: "search" }]);

    await link.click();
    await page.waitForURL("**/projects/default/search**");
    const row = page.locator(".project-changes button", { hasText: "Demo change" });
    await row.click();
    await page.waitForURL(`**/changes/${change.id}**`);
  },
  60_000,
);

test.skipIf(!usable)("in leader mode the project's page has keys of its own, none twice", async () => {
  const projects = withProject();
  projects.openWindow("search", "notes shell");
  const page = await open("/projects/default/search", { handle: projects.handle });
  await page.getByRole("button", { name: "Archive…" }).waitFor({ timeout: budget(10_000) });
  const labels = (): Promise<string[]> =>
    page.evaluate(() =>
      [...document.querySelectorAll(".leader-key:not(.number)")].map((key) => key.textContent ?? ""),
    );
  for (const [view, own] of [
    ["", ["A", "S", "D", "G", "H", "J", "K"]],
    ["/orchestrator", ["A", "S", "D", "G", "H"]],
    ["/files", ["A", "S", "D", "K", "L"]],
  ] as const) {
    await page.goto(`${fake().url}/projects/default/search${view}`, { waitUntil: "domcontentloaded" });
    await page.locator(".change-panel .hint, .change-panel section, .change-panel .local").first().waitFor();
    await page.keyboard.press("Control+Space");
    await until(
      async () => {
        const shown = await labels();
        return own.every((key) => shown.includes(key));
      },
      true,
      budget(5_000),
      50,
    );
    const shown = await labels();
    expect(shown.length).toBe(new Set(shown).size);
    await page.keyboard.press("Escape");
  }
});

test.skipIf(!usable)("a click on a project's notice opens the window it is about", async () => {
  const projects = withProject();
  projects.openWindow("search", "notes shell");
  const page = await open("/projects", { handle: projects.handle });
  await page.locator("button.project-row", { hasText: "Search" }).waitFor({ timeout: budget(10_000) });
  fake().push(
    "notify",
    JSON.stringify({
      kind: "agent.done",
      level: "toast",
      label: "notes shell",
      note: "All written down.",
      workspace: "default",
      project: "search",
      window: "@p1",
      sound: false,
    }),
  );
  const toast = page.locator(".toast", { hasText: "All written down." });
  await toast.waitFor({ timeout: budget(5_000) });
  expect(await toast.textContent()).toContain("search");
  await toast.click();
  await page.waitForURL("**/projects/default/search/terminals");
});

test.skipIf(!usable)("a project never shows under the name of the one before it", async () => {
  const projects = withProject();
  projects.add("docs", { title: "The docs" });
  let answer = (): void => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  const page = await open("/projects/default/search", {
    handle: both(async ({ method, path }) => {
      if (method === "GET" && path === "/api/projects/docs") await held;
      return undefined;
    }, projects.handle),
  });
  await until(async () => page.title(), "Search", budget(10_000), 50);
  await page.evaluate(() => {
    const titles: string[] = [];
    Object.assign(window, { titles });
    new MutationObserver(() => titles.push(document.title)).observe(document.querySelector("title")!, {
      childList: true,
    });
  });
  await page.locator(".sidebar button.entry", { hasText: "Projects" }).click();
  await page.locator("button.project-row", { hasText: "The docs" }).click();
  await until(async () => page.title(), "docs", budget(5_000), 50);
  answer();
  await until(async () => page.title(), "The docs", budget(5_000), 50);
  expect(await page.evaluate(() => (window as unknown as { titles: string[] }).titles)).toEqual([
    "Corvi",
    "docs",
    "The docs",
  ]);
});

test.skipIf(!usable)(
  "every entry of the column has a key, however many pages the extensions have",
  async () => {
    const pages = ["leftovers", "tracker"].map((id) => ({ id, title: `The ${id}`, extension: id }));
    const page = await open("/", { answers: { "/api/pages": { pages } }, handle: fakeProjects().handle });
    await page.locator(".sidebar button.entry", { hasText: "The tracker" }).waitFor();
    await page.keyboard.press("Control+Space");
    const key = (label: string): Locator =>
      page.locator(".leader-key:not(.number)", { hasText: new RegExp(`^${label}$`) });
    await key("P").waitFor({ timeout: budget(5_000) });
    // The pages and Projects share the U: the third is Projects.
    await page.keyboard.press("u");
    await page
      .locator(".leader-key.number")
      .first()
      .waitFor({ timeout: budget(5_000) });
    expect(await page.locator(".leader-key.number").count()).toBe(3);
    await page.keyboard.press("3");
    await page.waitForURL("**/projects");
    await page.keyboard.press("Control+Space");
    await key("P").waitFor({ timeout: budget(5_000) });
    await page.keyboard.press("p");
    await page.waitForURL("**/events");
  },
);

test.skipIf(!usable)(
  "a project's notice in the log opens the project, or its window while it is there",
  async () => {
    const projects = withProject();
    projects.openWindow("search", "notes shell");
    const about = { workspace: "default", project: "search", at: "2026-12-19T10:00:00.000Z" };
    const page = await open("/events", {
      answers: {
        "/api/event-log": {
          events: [
            { id: "2", kind: "agent.done", title: "pi is done", window: "@p1", ...about },
            { id: "1", kind: "terminal.ended", title: "shell ended", window: "@gone", ...about },
          ],
        },
      },
      handle: projects.handle,
    });
    await page.locator("button.event-log-row", { hasText: "pi is done" }).click();
    await page.waitForURL("**/projects/default/search/terminals");
    await page.goto(`${fake().url}/events`, { waitUntil: "domcontentloaded" });
    await page.locator("button.event-log-row", { hasText: "shell ended" }).click();
    await page.waitForURL("**/projects/default/search**");
  },
);

test.skipIf(!usable)(
  "a schedule is made and edited in a dialog that says when it runs, and is turned off in its row",
  async () => {
    const projects = withProject();
    const page = await open("/projects/default/search", { handle: projects.handle });
    await openView(page, "Schedules");
    await page.getByText("No schedules yet.").waitFor({ timeout: budget(10_000) });
    await page.getByRole("button", { name: "New schedule" }).click();
    const making = page.getByRole("dialog", { name: "New schedule" });
    const create = making.getByRole("button", { name: /Create schedule/ });
    expect(await create.isDisabled()).toBe(true);
    // It opens on its title: typing needs no click.
    await page.keyboard.type("Update deps");
    await making.getByRole("combobox", { name: "Day" }).selectOption("Tuesday");
    await making.getByLabel("Time", { exact: true }).fill("08:30");
    await making.getByLabel("What the agent is asked").fill("Update them.");
    await making.getByText(/^Next: .*2027|^Next: .*Jan/).waitFor({ timeout: budget(5_000) });
    await page.keyboard.press("Control+Enter");
    await making.waitFor({ state: "detached", timeout: budget(5_000) });
    const [made] = projects.schedules("search");
    expect(made).toMatchObject({ title: "Update deps", cron: "30 8 * * 2", text: "Update them." });
    expect(made?.waitForSlot).toBe(false);
    expect(made?.agent).toBe("new");

    const row = page.locator('[data-schedule="update-deps"]');
    await row.getByText("Every Tuesday at 08:30").waitFor({ timeout: budget(5_000) });
    await row.getByRole("button", { name: "Edit Update deps" }).click();
    const editing = page.getByRole("dialog", { name: "Edit schedule" });
    expect(await editing.getByLabel("Time", { exact: true }).inputValue()).toBe("08:30");
    // The expression starts as what the pickers said, and a wrong one says so.
    await editing.getByRole("combobox", { name: "Repeat" }).selectOption("cron");
    const expression = editing.getByRole("textbox", { name: "Expression" });
    expect(await expression.inputValue()).toBe("30 8 * * 2");
    await expression.fill("30 8");
    await editing.getByText("cron: needs five fields").waitFor({ timeout: budget(5_000) });
    await expression.fill("*/10 8 * * 2");
    await editing.getByRole("checkbox", { name: /^Wait while the workspace/ }).check();
    await editing.getByRole("combobox", { name: "Agent" }).selectOption("The project's standing agent");
    await editing.getByRole("button", { name: /Save/ }).click();
    await editing.waitFor({ state: "detached", timeout: budget(5_000) });
    await row.getByText("*/10 8 * * 2").waitFor({ timeout: budget(5_000) });

    expect(projects.schedules("search")[0]).toMatchObject({ waitForSlot: true, agent: "standing" });

    await row.getByRole("checkbox").click();
    await row.getByText("turned off").waitFor({ timeout: budget(5_000) });
    expect(projects.schedules("search")[0]?.enabled).toBe(false);
  },
  60_000,
);

test.skipIf(!usable)(
  "a schedule's row says how its last run went, runs it now, and says why a file does not run",
  async () => {
    const projects = withProject();
    projects.addSchedule("search", {
      id: "deps",
      title: "Deps",
      runs: [{ at: new Date().toISOString(), outcome: "failed", detail: "that harness is turned off" }],
    });
    projects.addSchedule("search", { id: "broken", problem: "cron: needs five fields" });
    const page = await open("/projects/default/search/schedules", { handle: projects.handle });
    const deps = page.locator('[data-schedule="deps"]');
    await deps.getByText("that harness is turned off").waitFor({ timeout: budget(10_000) });
    const broken = page.locator('[data-schedule="broken"]');
    await broken.getByText("broken.schedule.md does not run: cron: needs five fields").waitFor();
    expect(await broken.getByRole("button").count()).toBe(0);

    await deps.getByRole("button", { name: "Run Deps now" }).click();
    await deps.getByText("last run started").waitFor({ timeout: budget(5_000) });
    await deps.getByRole("button", { name: "made" }).waitFor();
    // Its change is open now: the server refuses another, and the page says so.
    await deps.getByRole("button", { name: "Run Deps now" }).click();
    await page.locator(".error-banner", { hasText: "still open" }).waitFor({ timeout: budget(5_000) });
  },
  60_000,
);
