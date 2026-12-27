/**
 * The surfaces Corvi shows, written down once.
 *
 * The list is explicit rather than derived from the routes: a page's states — the leader layer,
 * a dialog over the list, the narrow window's drawer, the same dashboard in another theme — are
 * surfaces a route walk cannot see. What keeps the list complete is the run itself
 * (`scripts/screens/screens.ts` asks the server it started for its pages and change tabs and fatals on
 * anything without an entry) plus `tests/integration/scripts/screenCatalog.test.ts` for the cheap half: unique names,
 * every route a distinct view, every core change view covered.
 *
 * Plain data: no browser, no server, no fixture. `setup` runs against an already arrived page and
 * puts it in the state the entry is about; it is written for both the fixture walk
 * (`scripts/screens/screens.ts`) and the live walk (`scripts/screens/shot.ts`), so it may only use what the page
 * offers — no fixture ids beyond the change the runner hands it, and no direct HTTP. The theme is
 * not a setup step: it is a property, so the runner writes it before every navigation and no
 * entry can leave the browser changed for the next one.
 */
import type { Page } from "playwright";
import { isFinished, type Change } from "@corvi/changes/record";
import { budget } from "@corvi/test-support/wait";
import type { ThemeId } from "../../packages/ui-corvi/src/domain/theme.ts";

/** Where the capture is running, and which change it is showing: the fixture's own in
 * `scripts/screens/screens.ts`, the first change the instance lists for `scripts/screens/shot.ts`. */
export type SurfaceContext = {
  /** The change whose pages are captured: `change-plan`, `change-dashboard` and its themes,
   * `change-leader` and `change-review` are about this one. */
  readonly change: string;
  /** Resolves with the body of the first response whose request path is exactly `path` (the query
   * is ignored), and rejects at the walk's deadline if none arrives. For the pages that draw
   * nothing while their read is in flight: a row that never comes because the instance has none is
   * an answer too, and this is how a setup waits for the answer rather than for the row. */
  readonly answered: (path: string) => Promise<string>;
};

/** One surface: a page at an address, the state it is meant to be seen in, and what says it is
 * there. */
export type Surface = {
  /** Kebab-case and stable: the image's name and the gallery's key. */
  readonly name: string;
  /** The path, relative to the server the run started. */
  readonly route: string;
  /** The selector that says the page has arrived, before `setup` puts it in its state. */
  readonly ready: string;
  /** Puts the page in the state this entry is about (the leader layer, a dialog, the drawer). */
  readonly setup?: (page: Page, context: SurfaceContext) => Promise<void>;
  /** The look the page wears, written into the theme cookie before the navigation. Defaults to
   * Dusk, the app's own default. */
  readonly theme?: ThemeId;
  /** A surface only a real instance has: a shell, a live target. The live walk (`scripts/screens/shot.ts`)
   * captures it; the fixture walk (`scripts/screens/screens.ts`) skips it and names it in its output, so
   * the skip is never silent. A `live` entry is never captured against a fixture, and therefore
   * never compared. */
  readonly live?: boolean;
  /** Containers this page legitimately scrolls: one that hides its own content is not a finding.
   * The shell's (`SHELL_SCROLL`) and the canvases (`PANNED_CANVASES`) hold on every surface. */
  readonly scroll?: readonly string[];
  /** Defaults to 1280x900. */
  readonly viewport?: { readonly width: number; readonly height: number };
};

/** The change the fixture creates and captures. Fixed, so the routes below are plain strings. */
export const CHANGE = "PROJ-SCREENS";

/** The second change, an idea: the overview's list then shows both an idea and work in progress. */
export const IDEA = "PROJ-SCREENS-IDEA";

/** The viewport every surface is captured at unless it names its own. */
export const VIEWPORT: { readonly width: number; readonly height: number } = { width: 1280, height: 900 };

/** The change's URL for one of its pages: the plan has no segment, the rest name themselves. */
export const changeRoute = (page: string): string =>
  `/changes/${encodeURIComponent(CHANGE)}${page === "plan" ? "" : `/${page}`}`;

/** The change route's own prefix, which is what marks an entry as being about a change. */
const CHANGE_PATH = `/changes/${encodeURIComponent(CHANGE)}`;

/** A surface's address on the instance being captured. The catalog's change entries are written
 * against the fixture's change; a live walk replaces that one segment with the change its own
 * instance lists, so both walks reach the same page by the same rule. */
export const routeOf = (surface: Surface, change: string): string =>
  surface.route === CHANGE_PATH || surface.route.startsWith(`${CHANGE_PATH}/`)
    ? `/changes/${encodeURIComponent(change)}${surface.route.slice(CHANGE_PATH.length)}`
    : surface.route;

/** Whether an entry is about a change, and so needs one on the instance being captured. */
export const isChangeSurface = (surface: Surface): boolean =>
  surface.route === CHANGE_PATH || surface.route.startsWith(`${CHANGE_PATH}/`);

/** The dashboard's arrival: its documents column has drawn the notes editor's text. */
const DASHBOARD_READY = ".column.documents .md-editor .cm-content";

/** The shell's own scroll containers, on every surface: the navigation column and the content
 * between the window's rows. An entry's `scroll` adds what its own page scrolls. */
export const SHELL_SCROLL: readonly string[] = [".sidebar", ".content", ".app-body"];

/** The roots of the canvases a person pans and zooms, on every surface. A canvas's layers are as
 * large as its pane and moved by the view's transform, so they reach past its edge while every node
 * is in view. Only the root is exempt: text a node cuts itself is still a finding, but a node the
 * view leaves past the canvas's edge is not. A canvas from another library adds its root here. */
export const PANNED_CANVASES: readonly string[] = [".react-flow"];

/** Where the page keeps the look it wears (`app-root/prefs.ts`): the runner writes each entry's
 * `theme` there before its navigation, in one place. */
export const THEME_COOKIE = "corvi:theme";

/** The elements the app draws a placeholder into while its data is on the way
 * (`app-root/app.tsx`, `change-page/client/ChangeView.tsx` and `CheckoutsCard.tsx`,
 * `dashboard/client/WidgetCard.tsx` and `PerRepoCard.tsx`). A placeholder is a settled box that
 * never moves, so `settleLayout` cannot tell one from real content — the text is the only thing
 * that says whether the page has its data. */
export const LOADING_PLACEHOLDERS = ".hint, .summary, .detail, .change-card .facts .fact";

/** The placeholder text the app actually draws in those elements: `loading…` and a repository
 * card's `N/M repositories loaded…`. Matched whole, not as a substring of `/loading/i`: that
 * would also fire on real content a page can carry — a pull request titled "Fix loading
 * spinner", a hint beginning "unloading…" — and hold a fully loaded page until it times out.
 * Anything else in these elements is content the surface is about, not a missing answer. */
const PLACEHOLDER_TEXTS: readonly RegExp[] = [
  /^loading…$/,
  /^\d+\/\d+ repositories loaded…$/,
  // The overview card's facts row before its own read answers (`app-root/ChangeCard.tsx`): one
  // ellipsis where the facts will read, so an ellipsis-only fact is an unloaded card.
  /^…$/,
];

/** A pattern in the form Playwright can hand to the page: a `RegExp` is not a serializable
 * argument, its source and flags are. */
export type PlaceholderPattern = { readonly source: string; readonly flags: string };

export const LOADING_TEXTS: readonly PlaceholderPattern[] = PLACEHOLDER_TEXTS.map(({ source, flags }) => ({
  source,
  flags,
}));

/** Whether a placeholder's text says its data has not arrived. Trims, because the placeholder is
 * an element's whole text and the markup may indent it. */
export const isLoadingPlaceholder = (text: string): boolean => {
  const trimmed = text.trim();
  return LOADING_TEXTS.some((pattern) => new RegExp(pattern.source, pattern.flags).test(trimmed));
};

/** The leader layer: Ctrl+Space lays a keycap on every control the page offers. */
const leaderLayer = async (page: Page): Promise<void> => {
  await page.keyboard.press("Control+Space");
  await page.waitForSelector(".leader-layer");
};

/** The overview's cards fetch their own summary after they are on screen; until it lands the
 * facts row holds a single ellipsis. A capture before that is a picture of the placeholder — and
 * a different picture from the same page a second later — so every surface that shows the
 * overview waits for each card's facts, loaded or legitimately empty.
 *
 * The changes list's answer is what makes the frame final: `changes` is undefined until it
 * lands, and the page says "loading…" for that, while an empty answer draws the same "no ideas
 * yet / nothing in progress" state as an instance that really has no changes. Waiting for that
 * answer (the capture's `answered`) before reading the cards is therefore what tells a
 * zero-change instance from an unread one: after it, a frame with no cards is the empty state
 * and is a picture. When the answer has cards, their facts are waited for too, so the capture is
 * never the placeholder ellipsis. */
const overviewLoaded = async (page: Page, context: SurfaceContext): Promise<void> => {
  const body = await context.answered("/api/changes");
  // How many cards the answer says the overview will draw. A finished change is listed but drawn
  // nowhere on this page, so it is not one of them. A body that cannot be read leaves the count at
  // zero: this wait is about the cards the list names, not about validating the server's shape.
  let expected = 0;
  try {
    const listed = JSON.parse(body) as unknown;
    if (Array.isArray(listed)) {
      expected = listed.filter((change) => {
        const record = change as { readonly state?: Change["state"]; readonly completedAt?: string | null };
        return !isFinished({ state: record.state, completedAt: record.completedAt ?? undefined });
      }).length;
    }
  } catch {
    expected = 0;
  }
  await page.waitForFunction(
    (cards: number) => {
      const loading = [...document.querySelectorAll(".hint")].some(
        (element) => (element.textContent ?? "").trim() === "loading…",
      );
      if (loading) return false;
      const drawn = [...document.querySelectorAll(".change-card")];
      // An empty list draws no card and is a picture; a non-empty one must have drawn its cards.
      // Without this, `every` over no cards is vacuously true — exactly the gap between the
      // list's answer and React's first paint, which the capture would photograph as a loading
      // frame.
      if (drawn.length < cards) return false;
      return drawn.every((card) =>
        [...card.querySelectorAll(".facts .fact")].every((fact) => (fact.textContent ?? "").trim() !== "…"),
      );
    },
    expected,
    { timeout: budget(30_000) },
  );
};

/** A frame, so a render queued by the answer that just landed has been committed before the
 * caller reads the DOM. Harmless when the answer had already drawn what is being waited for. */
const afterRender = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

/**
 * The listing's answer, rows or none. The page's own root is what says the route is there, and
 * it is the same element in the revisions this catalog is walked against; what the listing adds
 * is rows. Those are waited for by the control every row carries rather than by the row's class:
 * `file-row` is markup a later revision introduced, and a readiness selector naming it would turn
 * a page that rendered fine into "failed on the base".
 *
 * A row is not the only answer, though: an instance with no file of that kind draws its empty
 * hints and never a row, which is the live walk's normal state on a fresh instance. So the page's
 * own read answering counts too — the capture watches the responses and hands the setup
 * `answered` — and whichever comes first is the listing having answered. The row wait stays first
 * because it is the revision-neutral one: a base whose endpoint this checkout no longer knows
 * still compares by the rows it draws.
 */
const listLoaded = async (
  page: Page,
  context: SurfaceContext,
  pageClass: string,
  filesPath: string,
): Promise<void> => {
  const rows = page
    .locator(`${pageClass} .widget`)
    .first()
    .getByRole("button", { name: "Edit" })
    .first()
    .waitFor();
  const answered = context.answered(filesPath);
  try {
    await Promise.race([rows, answered]);
  } finally {
    // The loser is not needed, and must not reject unhandled when its own deadline passes.
    rows.catch(() => undefined);
    answered.catch(() => undefined);
  }
  await afterRender(page);
};

/** The Projects page with its list read: its rows, or the answer that there are none. */
const projectsListed = async (page: Page, context: SurfaceContext): Promise<void> => {
  const row = page.locator("button.project-row").first().waitFor();
  const answered = context.answered("/api/projects");
  try {
    await Promise.race([row, answered]);
  } finally {
    // The loser is not needed, and must not reject unhandled when its own deadline passes.
    row.catch(() => undefined);
    answered.catch(() => undefined);
  }
  await afterRender(page);
};

/** Open the first project of the list, on its Overview. An instance with none has nothing to show: the
 * live walk turns this setup's failure into a named skip. */
const openFirstProject = async (page: Page, context: SurfaceContext): Promise<void> => {
  await projectsListed(page, context);
  await page.locator("button.project-row").first().click();
  await page.waitForSelector(".project-about .cm-content, .project-about .markdown-view");
};

/** From a project's page, its Schedules once they were read: the list, or that there are none. */
const openSchedules = async (page: Page): Promise<void> => {
  await page.getByLabel("Project views").getByRole("button", { name: "Schedules" }).click();
  await page.locator(".schedule-row, .project-schedules p.hint", { hasNotText: "loading" }).first().waitFor();
};

/** Open the first file of a folder of the default workspace in the Configuration view, or of
 * Built-in (`folder` empty). An instance with none there has nothing to show: the live walk turns
 * this setup's failure into a named skip. */
const openFirstConfigFile = async (page: Page, top: string, folder = ""): Promise<void> => {
  const tree = page.locator(".configuration-tree .fb-tree");
  const at = folder === "" ? top : `${top}/${folder}`;
  // Every folder on the way, a nested one's too (`principles/decisions`).
  const steps = folder === "" ? [] : folder.split("/");
  for (const path of [top, ...steps.map((_, index) => `${top}/${steps.slice(0, index + 1).join("/")}`)]) {
    const row = tree.locator(`[data-path="${path}"]`);
    try {
      await row.waitFor({ timeout: budget(10_000) });
    } catch (error) {
      // Only a wait that ran out says the folder is not there; a page that went away is its own failure.
      if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
      throw new Error(`the configuration has no ${path} folder`, { cause: error });
    }
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  }
  const files = tree.locator(`[data-path^="${at}/"]:not([aria-expanded])`);
  try {
    await files.first().waitFor({ timeout: budget(5_000) });
  } catch {
    throw new Error(`${at} holds no file to open`);
  }
  await files.first().click();
  await afterRender(page);
};

export const SURFACES: readonly Surface[] = [
  {
    name: "overview",
    route: "/",
    // The page itself, not a card: an instance with no changes has no card, and its empty state
    // is still the overview. `overviewLoaded` waits for the list's answer before deciding which
    // of the two the frame is.
    ready: ".page",
    setup: overviewLoaded,
  },
  {
    name: "overview-leader",
    route: "/",
    ready: ".page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await overviewLoaded(page, context);
      await leaderLayer(page);
    },
  },
  {
    // The wizard one screen: the plan on the left, the sections on the right, each collapsed to
    // its pick. Body, not frame: the steps arrive with the wizard's own fetch.
    name: "new-change",
    route: "/new",
    ready: ".wizard-body",
  },
  {
    // The Configuration view: the shipped files (Built-in) and each workspace, in one tree.
    name: "configuration",
    route: "/configuration",
    ready: '.configuration-tree [data-path="Built-in"]',
  },
  {
    // A prompt open beside the tree: the Markdown source with the fields' documentation.
    name: "configuration-prompt-editor",
    route: "/configuration",
    ready: '.configuration-tree [data-path="Built-in"]',
    setup: async (page: Page): Promise<void> => {
      await openFirstConfigFile(page, "default", "prompts");
      await page.waitForSelector(".configuration-editor .md-editor .cm-content");
    },
  },
  {
    // A design decision open beside the tree: the tree of principles and decisions, and its card.
    name: "configuration-principles-editor",
    route: "/configuration",
    ready: '.configuration-tree [data-path="Built-in"]',
    setup: async (page: Page): Promise<void> => {
      await openFirstConfigFile(page, "default", "principles/decisions");
      await page.waitForSelector(".principles-tree .principles-row");
    },
  },
  {
    // A workflow template open beside the tree: its graph, with the steps it can add.
    name: "configuration-template-editor",
    route: "/configuration",
    ready: '.configuration-tree [data-path="Built-in"]',
    setup: async (page: Page): Promise<void> => {
      await openFirstConfigFile(page, "default", "workflow-templates");
      await page.waitForSelector(".configuration-editor .workflow-node");
    },
  },
  {
    // A shipped file open beside the tree: read-only, with a copy to each workspace.
    name: "configuration-builtin",
    route: "/configuration",
    ready: '.configuration-tree [data-path="Built-in"]',
    setup: async (page: Page): Promise<void> => {
      await openFirstConfigFile(page, "Built-in");
      await page.waitForSelector(".configuration-editor .cm-content");
    },
  },
  {
    // The Projects page: the workspace's projects, each with its repositories and open changes.
    name: "projects",
    route: "/projects",
    ready: ".projects-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await projectsListed(page, context);
    },
  },
  {
    // The dialog New project opens: a title, and the repositories behind "Edit…".
    name: "project-new",
    route: "/projects",
    ready: ".projects-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await projectsListed(page, context);
      await page.getByRole("button", { name: "New project" }).click();
      await page.waitForSelector("dialog.new-project");
    },
  },
  {
    // A project's page on its Overview: PROJECT.md, the repositories, the history and the changes.
    name: "project",
    route: "/projects",
    ready: ".projects-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await openFirstProject(page, context);
    },
  },
  {
    // The project's folder, with PROJECT.md open beside it.
    name: "project-files",
    route: "/projects",
    ready: ".projects-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await openFirstProject(page, context);
      await page.getByLabel("Project views").getByRole("button", { name: "Files" }).click();
      await page.waitForSelector(".local .cm-content");
    },
  },
  {
    // What the project starts by itself: a schedule, its times and its last run.
    name: "project-schedules",
    route: "/projects",
    ready: ".projects-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await openFirstProject(page, context);
      await openSchedules(page);
    },
  },
  {
    // The dialog New schedule opens: when, what the agent is asked, and the next times.
    name: "project-schedule-new",
    route: "/projects",
    ready: ".projects-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await openFirstProject(page, context);
      await openSchedules(page);
      await page.getByRole("button", { name: "New schedule" }).click();
      await page.locator("dialog.schedule-dialog .schedule-next", { hasText: /\d/ }).waitFor();
    },
  },
  {
    // The project's orchestrator, stopped: the count, Start, and what it does. A running one is a live
    // terminal, which the walk does not start.
    name: "project-orchestrator",
    route: "/projects",
    ready: ".projects-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await openFirstProject(page, context);
      await page.getByLabel("Project views").getByRole("button", { name: "Orchestrator" }).click();
      await page.getByRole("button", { name: "Start", exact: true }).waitFor();
    },
  },
  {
    name: "feedback",
    route: "/feedback",
    ready: ".feedback-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await listLoaded(page, context, ".feedback-page", "/api/feedback");
    },
  },
  {
    // The Questions page: a change whose agent asked (one question still open, one answered in
    // the user's own words) above a change that will receive none, with the reason.
    name: "questions",
    route: "/questions",
    ready: ".questions-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      const listed = page.locator(".questions-page .questions-change").first().waitFor();
      const answered = context.answered("/api/questions");
      try {
        await Promise.race([listed, answered]);
      } finally {
        // The loser is not needed, and must not reject unhandled when its own deadline passes.
        listed.catch(() => undefined);
        answered.catch(() => undefined);
      }
      await afterRender(page);
    },
  },
  {
    // The Events page: what happened in the workspace, under its day.
    name: "events",
    route: "/events",
    ready: ".event-log-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await listLoaded(page, context, ".event-log-page", "/api/event-log");
    },
  },
  {
    // The new-feedback dialog the page's "New" (and the sidebar's feedback icon) opens: the
    // entry's fields, the repositories behind "Edit…", and Cancel beside Add.
    name: "feedback-new",
    route: "/feedback",
    ready: ".feedback-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await listLoaded(page, context, ".feedback-page", "/api/feedback");
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page.waitForSelector("dialog.feedback-dialog");
    },
  },
  {
    // The Feedback page's second tab: the caps the workspace's orchestrators share, and a line per
    // project.
    name: "feedback-orchestrator",
    route: "/feedback",
    ready: ".feedback-page",
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await listLoaded(page, context, ".feedback-page", "/api/feedback");
      await page.locator(".feedback-tabs .tab", { hasText: "Orchestrator" }).click();
      await page.waitForSelector(".feedback-orchestrator [data-orchestrator-slots]");
      await page.getByLabel("Working at once").waitFor();
    },
  },
  {
    name: "settings",
    route: "/settings",
    ready: ".settings-tree",
  },
  {
    // The file browser on its own (`@corvi/ui-file-browser`), over files the page holds in memory:
    // the same picture on every instance. Arrival is a row, since the tree lists after it mounts.
    name: "file-browser",
    route: "/sandbox/file-browser",
    ready: ".sandbox-page .fb-tree [role='treeitem']",
  },
  {
    // Its leader keys: the root, the address, the toolbar and the filter, in that order.
    name: "file-browser-leader",
    route: "/sandbox/file-browser",
    ready: ".sandbox-page .fb-tree [role='treeitem']",
    setup: leaderLayer,
  },
  {
    // A folder open, with the host's marks on its rows, and a row's context menu.
    name: "file-browser-menu",
    route: "/sandbox/file-browser",
    ready: ".sandbox-page .fb-tree [role='treeitem']",
    setup: async (page: Page): Promise<void> => {
      await page.locator('.fb-tree [data-path="src"]').click();
      await page.locator('.fb-tree [data-path="src/app.ts"]').waitFor();
      await page.locator('.fb-tree [data-path="src/app.ts"]').click({ button: "right" });
      await page.locator(".fb-menu").waitFor();
    },
  },
  {
    // Three rows selected with Shift, and the menu that acts on all of them.
    name: "file-browser-select",
    route: "/sandbox/file-browser",
    ready: ".sandbox-page .fb-tree [role='treeitem']",
    setup: async (page: Page): Promise<void> => {
      await page.locator('.fb-tree [data-path="src"]').click();
      await page.locator('.fb-tree [data-path="src/app.ts"]').waitFor();
      await page.locator('.fb-tree [data-path="src/app.ts"]').click();
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Shift+ArrowDown");
      await page.locator(".fb-tree [data-cursor]").click({ button: "right" });
      await page.locator(".fb-menu").waitFor();
    },
  },
  {
    // A row dragged over a folder: the folder and what is drawn below it are highlighted. The
    // drag is dispatched, since a shot holds no mouse button down.
    name: "file-browser-drag",
    route: "/sandbox/file-browser",
    ready: ".sandbox-page .fb-tree [role='treeitem']",
    setup: async (page: Page): Promise<void> => {
      await page.locator('.fb-tree [data-path="src"]').click();
      await page.locator('.fb-tree [data-path="src/app.ts"]').waitFor();
      await page.evaluate(() => {
        const data = new DataTransfer();
        const fire = (path: string, type: string): void => {
          document
            .querySelector(`.fb-tree [data-path="${path}"]`)
            ?.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
        };
        fire("notes.txt", "dragstart");
        fire("src", "dragenter");
        fire("src", "dragover");
      });
      await page.locator(".fb-tree .fb-drop-target").first().waitFor();
    },
  },
  {
    // The directories no change owns. Arrival is the page itself, not a row: a changes root with
    // nothing left behind is the page's normal state, and the data wait (`waitForData`) is what
    // says its "loading…" has gone — replaced by the listing or by "nothing left behind".
    name: "leftovers",
    route: "/leftovers",
    ready: ".page",
  },
  {
    // The deployments table. Arrival is the page's own refresh control, not its rows: a live
    // instance without `az` configured shows the page's error, and that is the honest picture of
    // that instance. The data wait is what says the read has answered, and the fixture answers
    // it below (see `stubFixtureServices` in scripts/screens/screens.ts), so the fixture's picture is the
    // table.
    name: "azure-devops",
    route: "/azure-devops",
    ready: ".page .refresh",
    scroll: [".table.deployments"],
  },
  {
    // The plan is the change's own document: its editor, filled from PLAN.md, in the tab a change
    // opens on.
    name: "change-plan",
    route: changeRoute("plan"),
    ready: ".plan-page .md-editor .cm-content",
    scroll: [".cm-scroller"],
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      // The fixture writes a plan, so its placeholder detaches when the text arrives. An instance
      // with an empty plan keeps the placeholder, and that empty editor is the page. Wait for the
      // read's answer, then give a non-empty document a moment to render; whichever state the
      // editor is in after that is what this surface is.
      const placeholder = ".plan-page .md-editor .cm-placeholder";
      const answered = context.answered(`/api/changes/${encodeURIComponent(context.change)}/plan`);
      const detached = page.waitForSelector(placeholder, { state: "detached" });
      try {
        await Promise.race([answered, detached]);
      } finally {
        answered.catch(() => undefined);
        detached.catch(() => undefined);
      }
      await page
        .waitForSelector(placeholder, { state: "detached", timeout: budget(2_000) })
        .catch(() => undefined);
    },
  },
  {
    // The plan as it reads: the switch above its editor. The choice is a cookie, and each surface
    // has a page context of its own.
    name: "change-plan-view",
    route: changeRoute("plan"),
    ready: ".plan-page .plan-toolbar .view-switch",
    scroll: [".markdown-view"],
    setup: async (page: Page): Promise<void> => {
      await page.locator(".plan-toolbar .view-switch button", { hasText: "View" }).click();
      await page.waitForSelector(".plan-page .markdown-view > *");
    },
  },
  {
    // The change's workflow: the fixture attaches the built-in feature template, so the canvas
    // shows its three steps, the pointer on the first, and the history's start.
    name: "change-workflow",
    route: changeRoute("workflow"),
    ready: ".workflow-page .workflow-node.current",
  },
  {
    name: "change-dashboard",
    route: changeRoute("dashboard"),
    ready: DASHBOARD_READY,
    scroll: [".cm-scroller", ".column.status"],
  },
  {
    name: "change-dashboard-ultramarine",
    route: changeRoute("dashboard"),
    ready: DASHBOARD_READY,
    theme: "ultramarine",
    scroll: [".cm-scroller", ".column.status"],
  },
  {
    name: "change-dashboard-raven",
    route: changeRoute("dashboard"),
    ready: DASHBOARD_READY,
    theme: "raven",
    scroll: [".cm-scroller", ".column.status"],
  },
  {
    name: "change-dashboard-spaces",
    route: changeRoute("dashboard"),
    ready: DASHBOARD_READY,
    theme: "spaces",
    scroll: [".cm-scroller", ".column.status"],
  },
  {
    // The change's own row: the views, the terminal and its "+", then the title row's menus.
    name: "change-leader",
    route: changeRoute("dashboard"),
    ready: DASHBOARD_READY,
    setup: leaderLayer,
    scroll: [".cm-scroller", ".column.status"],
  },
  {
    // The local-changes pane: the files on the left, the diff of the selected one on the right.
    name: "change-review",
    route: changeRoute("review"),
    ready: ".local .files .group",
    scroll: [".local .files", ".local .diff-pane"],
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      // A repository with a clean tree still gets its group and a "clean" state, so the pane has
      // arrived with no file to open. Wait for each repository's local-status read to answer, then
      // the absence of a row is the instance having no uncommitted work; the live walk skips it.
      await context.answered(`/api/ext/review/changes/${encodeURIComponent(context.change)}/local`);
      await page.waitForFunction(() => {
        const states = [...document.querySelectorAll(".local .files .group .state")];
        return states.length > 0 && states.every((state) => (state.textContent ?? "").trim() !== "…");
      });
      const files = page.locator(".local .files .file");
      if ((await files.count()) === 0) throw new Error("the change has no uncommitted file to review");
      await files.first().click();
      await page.waitForSelector(".local .diff-pane .diff .line");
    },
  },
  {
    // The same tab's file browser: the change folder, with its repositories as folders in it.
    name: "change-files",
    route: changeRoute("review"),
    ready: ".local .files .group",
    setup: async (page: Page): Promise<void> => {
      await page.locator(".local").getByRole("tab", { name: "Files", exact: true }).click();
      await page.waitForSelector(".local .change-files [role='treeitem']");
    },
  },
  {
    // The navigation column as the drawer it becomes below 720px: 700 wide, because that is the
    // window width the CSS turns the column into an overlay at.
    name: "drawer",
    route: "/",
    ready: ".drawer-toggle",
    viewport: { width: 700, height: 700 },
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      await overviewLoaded(page, context);
      await page.locator(".drawer-toggle").click();
      await page.waitForSelector(".sidebar.open");
    },
  },
  {
    // The change's terminal: a real shell on the host, which only a running instance has. A
    // fixture walk skips it: xterm's timing is the least deterministic thing in the app, and a
    // comparison is only worth the name when both pictures cancel.
    name: "change-terminal",
    // The tab row's "+", which a change has with or without a window.
    route: changeRoute("terminals"),
    ready: ".change-tabs button.window-tab.new",
    live: true,
    // Two harmless commands in the change's own checkout, so the capture shows a shell that has
    // answered rather than an empty screen. Nothing outside the checkout is touched.
    setup: async (page: Page, context: SurfaceContext): Promise<void> => {
      // A change may have no window yet, and one is made only by an explicit open: the "+" and then
      // the dialog's first key, a shell.
      await context.answered("/api/terminals");
      await afterRender(page);
      if ((await page.locator(".change-tabs [data-window-index]").count()) === 0) {
        await page.locator(".change-tabs button.window-tab.new").click();
        await page.waitForSelector(".new-terminal-dialog[open]");
        await page.keyboard.press("1");
        await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
      }
      // Attached, not merely drawn: the pane sets `data-attached` once the socket is open, and a
      // keystroke before that has nowhere to go — the echo would be lost and the capture would show
      // only the second command.
      await page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(30_000) });
      await page.locator(".terminal-screen").click();
      await page.keyboard.type("echo 'corvi terminal on a host session'");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      await page.keyboard.type("ls");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(400);
    },
    scroll: [".terminal-screen .xterm-viewport"],
  },
  {
    // Where the theme is chosen: the Appearance section of Settings.
    name: "settings-appearance",
    route: "/settings",
    ready: ".settings-tree",
    setup: async (page: Page): Promise<void> => {
      // The tree's leaf, matched exactly: the group above it is "Appearance & Behavior", and a
      // substring match would hit both.
      await page
        .locator(".settings-tree .node")
        .filter({ hasText: /^Appearance$/ })
        .click();
      await page.waitForSelector(".theme-choices");
    },
  },
];

/** The file name a surface is written under: `NN-<name>.png`, numbered in catalog order. */
export const fileNameOf = (index: number, surface: Surface): string =>
  `${String(index + 1).padStart(2, "0")}-${surface.name}.png`;
