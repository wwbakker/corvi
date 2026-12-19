import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { settleLayout } from "@corvi/test-support/browser";
import { budget, waitFor } from "@corvi/test-support/wait";
import type { PagesResponseDto, TerminalsResponseDto } from "@corvi/contracts/api";
import { TITLE_BAR_HEIGHT, TRAFFIC_LIGHTS } from "../src/domain/chrome.ts";
import { THEMES } from "../src/domain/theme.ts";
import { change } from "./page/answers.ts";
import { fakeChanges } from "./page/changes.ts";
import { fakeConfigFiles } from "./page/configFiles.ts";
import { openConfigFile } from "./page/configuration.ts";
import { editorLoaded } from "./page/editor.ts";
import { usePageHarness, type OpenOptions } from "./page/harness.ts";
import { fakeNotes } from "./page/notes.ts";
import { CHANGE, WINDOWS, type FakeHandler } from "./page/server.ts";

/**
 * Every top-level page opens with its chrome (`PageChrome`): the shell's rules for the window's top
 * edge key on that block being the page's first child, and a row put above it silently loses all of
 * them — the content's top padding comes back and an editor overflows, the title row is no longer
 * the window's drag region, and on a narrow window the drawer toggle covers the first control. Each
 * page is checked for all of that, so a page that moves something above its chrome fails here
 * rather than in a review.
 */
const { usable, open } = await usePageHarness("page-chrome");

const TEMPLATE = "label: Feature\nstart: plan\nsteps: [{ id: plan, step: plan }]\nedges: []\n";
const STEP = "---\nlabel: Plan\nkind: agent\n---\nWork out the approach.\n";

/** A template and a step in the default workspace, so the Configuration view's editors have something to show. */
const workflowFiles = (): FakeHandler =>
  fakeConfigFiles({
    workspaces: {
      default: [
        ["workflow-templates/feature.workflow.yaml", TEMPLATE],
        ["workflow-steps/plan.step.md", STEP],
      ],
    },
  }).handle;

/** What the desktop app gives the page: with it the shell is `.hosted`, and the drag region is on. */
const hostBridge = (): void => {
  (window as unknown as { corviHost?: unknown }).corviHost = {
    platform: "linux",
    notify: () => {},
    onOpenWindow: () => {},
    setContextMenu: () => {},
    restart: () => {},
  };
};

/** A page as the shell lays it out: the route, and what to do once it is open (open an editor). */
type Route = { readonly path: string; readonly then?: (page: Page) => Promise<void> };

const editing =
  (path: string, ready: string): ((page: Page) => Promise<void>) =>
  async (page) => {
    await openConfigFile(page, path);
    await page
      .locator(`.configuration-editor ${ready}:visible`)
      .first()
      .waitFor({ timeout: budget(10_000) });
  };

const ROUTES: readonly Route[] = [
  { path: "/" },
  { path: "/configuration" },
  {
    path: "/configuration",
    then: editing("default/workflow-templates/feature.workflow.yaml", ".workflow-node"),
  },
  { path: "/configuration", then: editing("default/workflow-steps/plan.step.md", ".md-editor") },
  { path: "/feedback" },
  { path: "/questions" },
  { path: "/settings" },
];

/** The page: the content's child, or inside the fieldset the shell puts around a workspace's page. */
const PAGE = ":is(.content > .page, .content > .widgets-fieldset > .page)";

const openRoute = async (route: Route, options: OpenOptions = {}): Promise<Page> => {
  const page = await open(route.path, { handle: workflowFiles() }, options);
  await page.locator(`${PAGE} > .page-chrome`).waitFor({ timeout: budget(10_000) });
  await route.then?.(page);
  return page;
};

/** Where the page's first rows are, read in the page. */
type Measured = {
  readonly firstIsChrome: boolean;
  readonly top: number;
  readonly paddingTop: string;
  readonly overflow: number;
  /** From the chrome's lower edge to the first row under it that shows. */
  readonly gap: number | null;
  readonly headerLeft: number | null;
  readonly tabLeft: number | null;
  readonly toggleRight: number;
  readonly headerRegion: string | null;
  readonly tabsRegion: string | null;
};

const measure = (page: Page): Promise<Measured> =>
  page.evaluate((selector) => {
    const content = document.querySelector<HTMLElement>(".content")!;
    const first = document.querySelector<HTMLElement>(selector)!.firstElementChild!;
    const header = first.querySelector<HTMLElement>(":scope > header");
    const tabs = first.querySelector<HTMLElement>(":scope > .tabs");
    const region = (element: Element | null): string | null =>
      element === null ? null : getComputedStyle(element).getPropertyValue("-webkit-app-region") || null;
    const firstControl = header?.querySelector<HTMLElement>("h2") ?? null;
    let next = first.nextElementSibling;
    while (next instanceof HTMLElement && next.offsetParent === null) next = next.nextElementSibling;
    return {
      firstIsChrome: first.classList.contains("page-chrome"),
      top: Math.round(first.getBoundingClientRect().top),
      paddingTop: getComputedStyle(content).paddingTop,
      overflow: content.scrollHeight - content.clientHeight,
      gap:
        next === null
          ? null
          : Math.round(next.getBoundingClientRect().top - first.getBoundingClientRect().bottom),
      headerLeft: firstControl === null ? null : Math.round(firstControl.getBoundingClientRect().left),
      tabLeft:
        tabs?.querySelector(".tab") == null
          ? null
          : Math.round(tabs.querySelector(".tab")!.getBoundingClientRect().left),
      toggleRight: Math.round(document.querySelector(".drawer-toggle")?.getBoundingClientRect().right ?? 0),
      headerRegion: region(header),
      tabsRegion: region(tabs),
    };
  }, PAGE);

for (const route of ROUTES) {
  const name = `${route.path}${route.then === undefined ? "" : ` (editing ${ROUTES.indexOf(route)})`}`;

  test.skipIf(!usable)(
    `${name}: the chrome is the first row, at the window's top edge, and the content does not overflow`,
    async () => {
      const page = await openRoute(route);
      const at = await measure(page);
      expect(at.firstIsChrome).toBe(true);
      expect(at.top).toBe(0);
      expect(at.paddingTop).toBe("0px");
      // Only the editors fill the window; a list this short must not scroll either.
      expect(at.overflow).toBeLessThanOrEqual(1);
      // The block's own space below it: what follows never touches the line under the chrome.
      if (at.gap !== null) expect(at.gap).toBeGreaterThanOrEqual(16);
    },
    60_000,
  );

  test.skipIf(!usable)(
    `${name}: on a narrow window the title and the tabs clear the drawer toggle`,
    async () => {
      const page = await openRoute(route, { viewport: { width: 600, height: 700 } });
      const at = await measure(page);
      expect(at.toggleRight).toBeGreaterThan(0);
      expect(at.headerLeft).toBeGreaterThanOrEqual(at.toggleRight);
      if (at.tabLeft !== null) expect(at.tabLeft).toBeGreaterThanOrEqual(at.toggleRight);
    },
    60_000,
  );

  test.skipIf(!usable)(
    `${name}: in the app the title row drags the window and the tab row does not`,
    async () => {
      const page = await openRoute(route, { init: hostBridge });
      await page.locator(".app.hosted").waitFor();
      const at = await measure(page);
      expect(at.headerRegion).toBe("drag");
      if (at.tabsRegion !== null) expect(at.tabsRegion).not.toBe("drag");
    },
    60_000,
  );
}

/** The one page outside the app: the pairing screen replaces it, in a content frame of its own, so
 * the chrome keeps its space below and reaches the window's sides while the page keeps its padding. */
test.skipIf(!usable)(
  "the pairing screen's chrome is the window's, and its page keeps the content's padding",
  async () => {
    const page = await open("/", {
      handle: (request) =>
        request.path === "/api/devices/session"
          ? Response.json({ error: "this device is not paired" }, { status: 401 })
          : undefined,
    });
    await page.locator(".page.pairing > .page-chrome").waitFor({ timeout: budget(10_000) });
    const at = await page.evaluate(() => {
      const chrome = document.querySelector(".page.pairing > .page-chrome")!;
      const box = chrome.getBoundingClientRect();
      const next = chrome.nextElementSibling!.getBoundingClientRect();
      const title = chrome.querySelector("h2")!.getBoundingClientRect();
      const form = document.querySelector(".page.pairing form")!.getBoundingClientRect();
      return {
        gap: Math.round(next.top - box.bottom),
        chrome: { top: Math.round(box.top), left: Math.round(box.left), right: Math.round(box.right) },
        title: Math.round(title.left),
        hint: Math.round(next.left),
        form: Math.round(form.left),
        width: window.innerWidth,
      };
    });
    expect(at.gap).toBe(16);
    expect(at.chrome).toEqual({ top: 0, left: 0, right: at.width });
    expect([at.title, at.hint, at.form]).toEqual([24, 24, 24]);
    // No column beside it, so no corner to turn.
    expect(await pageOutline(page, ".page.pairing > .page-chrome")).toEqual(SQUARE);
  },
  60_000,
);

/** Where the column's line starts, from the top of the page: its custom property, resolved by
 * laying out a probe as tall as it. */
const columnEdgeTop = (page: Page): Promise<number> =>
  page.locator(".sidebar").evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.cssText = "position: absolute; width: 0; height: var(--column-edge-top)";
    el.append(probe);
    const height = Math.round(probe.getBoundingClientRect().height);
    probe.remove();
    return height;
  });

test.skipIf(!usable)(
  "the column's line starts under the change's bar, a wrapped tab row included",
  async () => {
    // Enough windows that their tabs do not fit one row beside the column.
    const windows = Array.from({ length: 14 }, (_, index) => ({
      ...WINDOWS[0]!,
      index,
      id: `@${index + 1}`,
      label: `a window with a long name ${index + 1}`,
      active: index === 0,
    }));
    const page = await open(`/changes/${CHANGE.id}`, {
      answers: { "/api/terminals": { [CHANGE.id]: windows } satisfies TerminalsResponseDto },
    });
    await page.locator(".change-chrome nav.window-tabs [data-window-index='13']").waitFor({
      timeout: budget(10_000),
    });
    const chrome = async (): Promise<number> =>
      Math.round((await page.locator(".change-chrome").boundingBox())!.height);
    // The title row is the window's title bar; one tab row under it is 40px and its line.
    const titleBar = Math.round((await page.locator(".change-bar").boundingBox())!.height);
    const oneRow = titleBar + 41;
    expect(await chrome()).toBeGreaterThan(oneRow);
    expect(await columnEdgeTop(page)).toBe(await chrome());
    // Away from the change, the line is back under the title row: the height is not left behind.
    await page.locator(".sidebar .entry", { hasText: "Configuration" }).click();
    await page.locator(".page.configuration-page").waitFor();
    expect(await columnEdgeTop(page)).toBe(titleBar);
  },
  60_000,
);

/** What a part of the window's frame is painted with: the colour or gradient, and the blur. */
type Material = { readonly colour: string; readonly image: string; readonly blur: string };

/** The frame's three parts as the page resolved them. The strip paints its line above its material,
 * so its material's image is its last layer. */
const frameMaterials = (page: Page): Promise<readonly Material[]> =>
  page.evaluate(() => {
    const material = (selector: string, pseudo?: string): Material => {
      const style = getComputedStyle(document.querySelector(selector)!, pseudo);
      const layers = style.backgroundImage.split(/, (?=linear-gradient|none)/);
      return {
        colour: style.backgroundColor,
        image: layers.at(-1)!,
        blur: style.backdropFilter,
      };
    };
    return [material(".sidebar"), material(".change-chrome", "::before"), material(".tool-strip")];
  });

/** A page with no corner: a straight line along its top. */
const SQUARE = { left: "0px", right: "0px", leftLine: "0px", rightLine: "0px" };

/** The line around the page's top edge: its two corners, and the sides drawn under them. */
const pageOutline = (
  page: Page,
  chrome: string,
): Promise<{ left: string; right: string; leftLine: string; rightLine: string }> =>
  page.locator(chrome).evaluate((el) => {
    const style = getComputedStyle(el, "::after");
    return {
      left: style.borderTopLeftRadius,
      right: style.borderTopRightRadius,
      leftLine: style.borderLeftWidth,
      rightLine: style.borderRightWidth,
    };
  });

test.skipIf(!usable)(
  "the top bar and the strip of views are the column's material in every theme",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/plan`);
    await page
      .locator(".tool-strip .tool-tab")
      .first()
      .waitFor({ timeout: budget(10_000) });
    for (const theme of THEMES) {
      await page.evaluate((id) => {
        document.documentElement.dataset.theme = id;
      }, theme.id);
      const [column, bar, strip] = await frameMaterials(page);
      expect(bar).toEqual(column!);
      expect(strip).toEqual(column!);
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "the page is rounded where the frame turns a corner, and only there",
  async () => {
    const leftOnly = { ...SQUARE, left: "14px", leftLine: "1px" };
    const changePage = await open(`/changes/${CHANGE.id}/plan`);
    await changePage
      .locator(".tool-strip .tool-tab")
      .first()
      .waitFor({ timeout: budget(10_000) });
    expect(await pageOutline(changePage, ".change-chrome")).toEqual({
      left: "14px",
      right: "14px",
      leftLine: "1px",
      rightLine: "1px",
    });
    // A narrow window has no column beside the page; the strip is still there.
    await changePage.setViewportSize({ width: 600, height: 800 });
    expect(await pageOutline(changePage, ".change-chrome")).toEqual({
      ...SQUARE,
      right: "14px",
      rightLine: "1px",
    });

    // Elsewhere there is no strip: the wizard's header is a bar of its own.
    const home = await openRoute({ path: "/" });
    expect(await pageOutline(home, `${PAGE} > .page-chrome`)).toEqual(leftOnly);
    const wizard = await open("/new");
    await wizard.locator(".wizard > header").waitFor({ timeout: budget(10_000) });
    expect(await pageOutline(wizard, ".wizard > header")).toEqual(leftOnly);
  },
  60_000,
);

test.skipIf(!usable)(
  "the column's line starts under a page's tab row",
  async () => {
    const page = await openRoute({ path: "/feedback" });
    const chrome = (await page.locator(`${PAGE} > .page-chrome`).boundingBox())!;
    expect(await columnEdgeTop(page)).toBe(Math.round(chrome.height));
  },
  60_000,
);

test.skipIf(!usable)(
  "the change bar's menus never blur the terminal they hang over",
  async () => {
    const page = await open(`/changes/${CHANGE.id}`);
    await page.locator(".change-bar button.actions").click({ timeout: budget(10_000) });
    const menu = page.locator(".change-bar .menu-items");
    await menu.waitFor();
    expect(await menu.evaluate((el) => getComputedStyle(el).backdropFilter)).toBe("none");
  },
  60_000,
);

test.skipIf(!usable)(
  "a message under the change's bar squares the page's top, so no corner crosses it",
  async () => {
    // A record from a newer Corvi: the page says so in a notice between the bar and the body.
    const page = await open(`/changes/${CHANGE.id}/plan`, {
      answers: { [`/api/changes/${CHANGE.id}`]: { ...change, formatVersion: 9999 } },
    });
    await page.locator(".change-page > .notice").waitFor({ timeout: budget(10_000) });
    expect(await pageOutline(page, ".change-chrome")).toEqual(SQUARE);
  },
  60_000,
);

/** The changes whose chrome is measured: one with no window, and two whose tabs need a second row. */
const ONE = { id: "PROJ-1", title: "Anonymise customer names", state: "Implementation" } as const;
const WRAP = { id: "PROJ-WRAP", title: "Four windows", state: "Implementation" } as const;
const FILL = { id: "PROJ-FILL", title: "Six windows", state: "Implementation" } as const;

/** `count` windows whose names are too long to share one row of tabs. */
const longWindows = (count: number): TerminalsResponseDto[string] =>
  Array.from({ length: count }, (_, index) => ({
    ...WINDOWS[0]!,
    index,
    id: `@${index + 1}`,
    label: `A long window title number ${index + 1}`,
    active: index === 0,
  }));

/** A change's dashboard with its notes, in a workspace that offers the Azure DevOps page too. */
const openDashboard = async (
  id: string,
  viewport: { readonly width: number; readonly height: number },
): Promise<Page> => {
  const changes = fakeChanges([ONE, WRAP, FILL]);
  // Notes as tall as their editor grows, so the dashboard has something to scroll.
  const long = Array.from({ length: 30 }, (_, index) => `note ${index + 1}`).join("\n");
  const notes = fakeNotes({ [ONE.id]: long, [WRAP.id]: long, [FILL.id]: long });
  const page = await open(
    `/changes/${id}/dashboard`,
    {
      answers: {
        "/api/terminals": {
          [WRAP.id]: longWindows(4),
          [FILL.id]: longWindows(6),
        } satisfies TerminalsResponseDto,
        "/api/pages": {
          pages: [{ id: "azure-devops", title: "Azure DevOps", extension: "azure-devops" }],
        } satisfies PagesResponseDto,
        "/api/ext/azure-devops/services": { services: [], environments: ["accept"] },
      },
      handle: (request) => notes.handle(request) ?? changes.handle(request),
    },
    { viewport },
  );
  await editorLoaded(page.locator(".column.documents .md-editor"));
  return page;
};

/** The app's window on macOS, whose traffic lights the page's first row keeps clear of. */
const macBridge = (): void => {
  (window as unknown as { corviHost?: unknown }).corviHost = {
    platform: "darwin",
    notify: () => {},
    onOpenWindow: () => {},
    setContextMenu: () => {},
    restart: () => {},
  };
};

test.skipIf(!usable)(
  "the title row is the page's first, and the one tab row sits under it",
  async () => {
    // The title row is the window's title bar in the app: full-bleed, one title bar tall, and it
    // holds what the change is — name, id, branch — with its state and actions. Neither row holds
    // any of the other's controls, and both stay put while the page scrolls under them.
    const page = await openDashboard(ONE.id, { width: 1000, height: 600 });
    const titleRow = page.locator(".change-bar");
    await titleRow.locator(".change-name").waitFor();

    // What the change is: its name and its branch, and the name is also the OS window's title.
    // The id is not repeated here — the branch starts with it.
    expect((await titleRow.locator(".change-name").innerText()).trim()).toBe(ONE.title);
    expect(await titleRow.locator(".change-id").count()).toBe(0);
    expect((await titleRow.locator(".change-branch").innerText()).trim()).toContain(ONE.id);
    await page.waitForFunction((title) => document.title === title, ONE.title);
    expect(await page.title()).toBe(ONE.title);

    // No tabs in the title row: they are the row under it.
    expect(await titleRow.locator(".tab").count()).toBe(0);
    expect(await titleRow.locator(".window-tab").count()).toBe(0);

    // Edge to edge and exactly the title bar's height: it lines up with the column's brand row.
    const stripBox = await titleRow.boundingBox();
    const columnBox = await page.locator(".content").boundingBox();
    if (!stripBox || !columnBox) throw new Error("the change's title row did not lay out");
    expect(Math.abs(stripBox.width - columnBox.width)).toBeLessThanOrEqual(1);
    expect(Math.round(stripBox.height)).toBe(TITLE_BAR_HEIGHT);

    // The tab row is the terminal windows'; the change's views are the strip down the right edge.
    const tabsRow = page.locator(".change-tabs");
    await tabsRow.locator(".window-tabs").waitFor();
    expect(await tabsRow.locator(".window-tabs").count()).toBe(1);
    expect(await tabsRow.locator(".tool-tab, .tab-separator").count()).toBe(0);
    await waitFor(
      "the change's views",
      async () =>
        (
          await page
            .locator(".tool-strip .tool-tab")
            .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("title")))
        ).join("|") === "Plan|Workflow|Dashboard|Files",
      budget(15_000),
    );

    // The state and the actions are the title row's, not the tabs': two menus, the state's
    // first.
    await titleRow.locator(".menu > button").first().waitFor();
    expect(await titleRow.locator(".menu > button").count()).toBe(2);
    expect(await tabsRow.locator(".menu").count()).toBe(0);

    // The two rows are one sticky block: the wrapper carries the stickiness, so neither row has
    // an offset of its own that would have to track the other's height.
    const chrome = page.locator(".change-chrome");
    expect(await chrome.evaluate((el) => getComputedStyle(el).position)).toBe("sticky");
    // The row is relatively positioned only to keep the title row's menus above it; the wrapper
    // is what sticks, so the row needs no offset of its own.
    expect(await tabsRow.evaluate((el) => getComputedStyle(el).position)).toBe("relative");
    expect(await tabsRow.evaluate((el) => getComputedStyle(el).top)).toBe("0px");

    // Both stay put while the cards scroll under them: they are the window's chrome, not part
    // of what you read. The page does not scroll — the dashboard in its panel does.
    const resting = await Promise.all([titleRow.boundingBox(), tabsRow.boundingBox()]);
    const scrolled = await page.evaluate(() => {
      const scroller = [
        ...document.querySelectorAll<HTMLElement>(".column, .content, .change-panel .widgets-fieldset"),
      ].find((element) => element.scrollHeight > element.clientHeight + 1);
      if (scroller === undefined) return false;
      scroller.scrollBy(0, 400);
      return scroller.scrollTop > 0;
    });
    expect(scrolled).toBe(true);
    const [stoppedTitle, stoppedTabs] = await Promise.all([titleRow.boundingBox(), tabsRow.boundingBox()]);
    expect(stoppedTitle!.y).toBe(resting[0]!.y);
    expect(Math.abs(stoppedTabs!.y - (stoppedTitle!.y + stoppedTitle!.height))).toBeLessThanOrEqual(1);

    // The navigation column: one line per change, its name, and no id of its own. The branch — the id
    // with a slug after it — is the entry's tooltip.
    const entry = page.locator(".sidebar .entry.change", { hasText: ONE.title });
    await entry.locator(".subject").waitFor();
    expect(await entry.locator(".id").count()).toBe(0);
    expect((await entry.locator(".subject").innerText()).trim()).toBe(ONE.title);
    expect(await entry.getAttribute("title")).toContain(ONE.id);
  },
  60_000,
);

test.skipIf(!usable)(
  "the chrome reaches the window's top edge and leaves the page its air",
  async () => {
    // A sticky box's margin edge is clamped to the scrollport, so a negative top margin cannot lift
    // the chrome: the content's top padding is what goes instead. These are the numbers it buys —
    // the row's top edge is the window's, level with the column's brand row beside it, and the
    // space the row keeps below it belongs to the page again.
    // A change's chrome: the window's row and the change's own, sticky together.
    const page = await openDashboard(ONE.id, { width: 1000, height: 600 });
    const goto = (path: string): Promise<unknown> =>
      page.goto(new URL(path, page.url()).href, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".widgets .widget");
    await settleLayout(page);
    const dashboard = await page.evaluate(() => {
      const chrome = document.querySelector<HTMLElement>(".change-chrome");
      const card = document.querySelector<HTMLElement>(".widgets .widget");
      const panel = document.querySelector<HTMLElement>(".change-panel");
      const header = document.querySelector<HTMLElement>(".change-panel-header");
      if (chrome === null || card === null || panel === null || header === null) return null;
      const chromeBox = chrome.getBoundingClientRect();
      return {
        chromeTop: Math.round(chromeBox.top),
        panelGap: Math.round(panel.getBoundingClientRect().top - chromeBox.bottom),
        air: Math.round(card.getBoundingClientRect().top - header.getBoundingClientRect().bottom),
      };
    });
    if (dashboard === null) throw new Error("the dashboard's chrome did not lay out");
    expect(dashboard.chromeTop).toBe(0);
    // The panel starts where the chrome ends, and the dashboard keeps its inset under the
    // panel's header — the air the terminal's frame beside it keeps too.
    expect(dashboard.panelGap).toBe(0);
    expect(dashboard.air).toBe(14);

    // The dashboard, not the page, is what scrolls: its one list of cards. Shrink the window
    // until it must, then scroll it: the cards move by exactly the scroll and the chrome does
    // not, because the chrome is not part of what it carries.
    await page.setViewportSize({ width: 1000, height: 320 });
    await settleLayout(page);
    const column = await page.evaluate(() => {
      const chrome = document.querySelector<HTMLElement>(".change-chrome");
      const card = document.querySelector<HTMLElement>(".widgets .widget");
      // What the first card scrolls in — the dashboard as one list — so the card is the thing the
      // scroll moves.
      const scroller = card?.closest<HTMLElement>(".widgets-fieldset") ?? null;
      if (chrome === null || card === null || scroller === null) return null;
      const chromeTop = chrome.getBoundingClientRect().top;
      const cardTop = card.getBoundingClientRect().top;
      scroller.scrollBy(0, 150);
      return {
        scrolled: scroller.scrollTop,
        moved: Math.round(cardTop - card.getBoundingClientRect().top),
        chromeTop: Math.round(chromeTop),
        chromeTopAfter: Math.round(chrome.getBoundingClientRect().top),
      };
    });
    if (column === null) throw new Error("the dashboard did not scroll");
    expect(column.scrolled).toBeGreaterThan(0);
    expect(column.moved).toBe(Math.round(column.scrolled));
    expect(column.chromeTop).toBe(0);
    expect(column.chromeTopAfter).toBe(0);

    // Plain pages: the same header row with no change around it. The row each leads is its
    // hint, so that is the row the header's own space below is measured on.
    await page.setViewportSize({ width: 1000, height: 600 });
    const pageRow = async (route: string): Promise<{ headerTop: number; air: number } | null> => {
      await goto(route);
      await page.waitForSelector(".page > .page-chrome");
      await settleLayout(page);
      return page.evaluate(() => {
        const header = document.querySelector<HTMLElement>(".page > .page-chrome");
        const first = header?.nextElementSibling;
        if (header === null || !(first instanceof HTMLElement)) return null;
        const headerBox = header.getBoundingClientRect();
        return {
          headerTop: Math.round(headerBox.top),
          air: Math.round(first.getBoundingClientRect().top - headerBox.bottom),
        };
      });
    };
    for (const route of ["/configuration", "/settings"]) {
      const row = await pageRow(route);
      if (row === null) throw new Error(`the ${route} page did not lay out`);
      expect(row.headerTop).toBe(0);
      expect(row.air).toBe(16);
    }

    // The same header on a page that scrolls under it: still at the window's top edge, with
    // nothing above it. The content is the scroller on a plain page, and it does not overflow at
    // the shared height, so the window shrinks until it must.
    await goto("/feedback");
    await page.waitForSelector(".feedback-page > .page-chrome");
    const overflows = (): Promise<boolean> =>
      page.evaluate(() => {
        const content = document.querySelector<HTMLElement>(".content");
        return content !== null && content.scrollHeight > content.clientHeight + 1;
      });
    for (const height of [600, 480, 360, 240]) {
      await page.setViewportSize({ width: 1000, height });
      await settleLayout(page);
      if (await overflows()) break;
    }
    if (!(await overflows())) {
      throw new Error(
        "the feedback page does not scroll even at 240px: it is too short to exercise a scrolled header",
      );
    }
    const scrolled = await page.evaluate(() => {
      const content = document.querySelector<HTMLElement>(".content");
      const header = document.querySelector<HTMLElement>(".feedback-page > .page-chrome");
      if (content === null || header === null) return null;
      content.scrollBy(0, 300);
      return {
        scrollTop: content.scrollTop,
        headerTop: Math.round(header.getBoundingClientRect().top),
      };
    });
    if (scrolled === null) throw new Error("the feedback page did not scroll");
    expect(scrolled.scrollTop).toBeGreaterThan(0);
    expect(scrolled.headerTop).toBe(0);

    // A tab row that wraps to a second line makes the chrome taller and nothing else: the row
    // still starts at the window's edge, and the cards under it keep their air.
    await page.setViewportSize({ width: 900, height: 420 });
    await goto(`/changes/${WRAP.id}/dashboard`);
    await page.waitForSelector(".widgets .widget");
    await page.waitForFunction(() => document.querySelectorAll(".window-tab").length >= 5);
    await settleLayout(page);
    const wrapping = await page.evaluate(() => {
      const chrome = document.querySelector<HTMLElement>(".change-chrome");
      const card = document.querySelector<HTMLElement>(".widgets .widget");
      const tabs = [...document.querySelectorAll<HTMLElement>(".window-tabs .window-tab")];
      const panel = document.querySelector<HTMLElement>(".change-panel");
      const header = document.querySelector<HTMLElement>(".change-panel-header");
      if (chrome === null || card === null || panel === null || header === null) return null;
      const chromeBox = chrome.getBoundingClientRect();
      return {
        chromeTop: Math.round(chromeBox.top),
        panelGap: Math.round(panel.getBoundingClientRect().top - chromeBox.bottom),
        air: Math.round(card.getBoundingClientRect().top - header.getBoundingClientRect().bottom),
        rows: new Set(tabs.map((tab) => Math.round(tab.getBoundingClientRect().top))).size,
      };
    });
    if (wrapping === null) throw new Error("the wrapped chrome did not lay out");
    expect(wrapping.rows).toBeGreaterThanOrEqual(2);
    expect(wrapping.chromeTop).toBe(0);
    expect(wrapping.panelGap).toBe(0);
    expect(wrapping.air).toBe(14);

    // The wizard's body ends where the page's padding begins. It is the flex chain's remainder,
    // not a viewport subtraction, so it cannot drift away from the window's bottom edge.
    await page.setViewportSize({ width: 1000, height: 600 });
    await goto("/new");
    await page.waitForSelector(".wizard-body .md-editor");
    await settleLayout(page);
    const wizard = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>(".wizard > header");
      const body = document.querySelector<HTMLElement>(".wizard-body");
      const content = document.querySelector<HTMLElement>(".content");
      if (header === null || body === null || content === null) return null;
      const contentBox = content.getBoundingClientRect();
      const paddingBottom = Number.parseFloat(getComputedStyle(content).paddingBottom);
      return {
        headerTop: Math.round(header.getBoundingClientRect().top),
        bodyTop: Math.round(body.getBoundingClientRect().top),
        bodyBottom: Math.round(body.getBoundingClientRect().bottom),
        pageBottom: Math.round(contentBox.bottom - paddingBottom),
      };
    });
    if (wizard === null) throw new Error("the wizard did not lay out");
    expect(wizard.headerTop).toBe(0);
    expect(Math.abs(wizard.bodyBottom - wizard.pageBottom)).toBeLessThanOrEqual(1);

    // The banner above the body is what the flex chain exists for: a refused create is the state
    // it appears in, and the body gives up exactly the banner's outer height, so the page still
    // ends where its padding begins. An id that is taken is the refusal.
    await page.getByLabel("Change id").fill(ONE.id);
    await page.getByRole("button", { name: "Create idea" }).click();
    await page.waitForSelector(".wizard > .error-banner");
    await settleLayout(page);
    const refused = await page.evaluate(() => {
      const banner = document.querySelector<HTMLElement>(".wizard > .error-banner");
      const body = document.querySelector<HTMLElement>(".wizard-body");
      const content = document.querySelector<HTMLElement>(".content");
      if (banner === null || body === null || content === null) return null;
      const bannerBox = banner.getBoundingClientRect();
      const bannerStyle = getComputedStyle(banner);
      const contentBox = content.getBoundingClientRect();
      const paddingBottom = Number.parseFloat(getComputedStyle(content).paddingBottom);
      return {
        message: banner.textContent ?? "",
        bannerHeight:
          bannerBox.height +
          Number.parseFloat(bannerStyle.marginTop) +
          Number.parseFloat(bannerStyle.marginBottom),
        bodyTop: Math.round(body.getBoundingClientRect().top),
        bodyBottom: Math.round(body.getBoundingClientRect().bottom),
        pageBottom: Math.round(contentBox.bottom - paddingBottom),
      };
    });
    if (refused === null) throw new Error("the refused wizard did not lay out");
    expect(refused.message).toContain(ONE.id);
    expect(Math.abs(refused.bodyTop - (wizard.bodyTop + refused.bannerHeight))).toBeLessThanOrEqual(1);
    expect(Math.abs(refused.bodyBottom - refused.pageBottom)).toBeLessThanOrEqual(1);

    // A window too short for the body's minimum scrolls the page: the header keeps its one row
    // at the window's edge rather than giving any of it up to the body.
    await page.setViewportSize({ width: 1000, height: 300 });
    await settleLayout(page);
    const shortWizard = await page.evaluate(() => {
      const content = document.querySelector<HTMLElement>(".content");
      const header = document.querySelector<HTMLElement>(".wizard > header");
      if (content === null || header === null) return null;
      content.scrollBy(0, 200);
      const box = header.getBoundingClientRect();
      return {
        scrollTop: content.scrollTop,
        headerTop: Math.round(box.top),
        headerHeight: Math.round(box.height),
      };
    });
    if (shortWizard === null) throw new Error("the short wizard did not lay out");
    expect(shortWizard.scrollTop).toBeGreaterThan(0);
    expect(shortWizard.headerTop).toBe(0);
    expect(shortWizard.headerHeight).toBe(TITLE_BAR_HEIGHT);

    // An extension page: the shell wraps it in a fieldset, between it and the content, and its
    // header is the same row at the window's edge with the same space below it.
    await page.setViewportSize({ width: 1000, height: 600 });
    await goto("/azure-devops");
    await page.waitForSelector(".widgets-fieldset .page > .page-chrome");
    await settleLayout(page);
    const extension = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>(".widgets-fieldset .page > .page-chrome");
      const first = header?.nextElementSibling;
      if (header === null || !(first instanceof HTMLElement)) return null;
      const headerBox = header.getBoundingClientRect();
      return {
        headerTop: Math.round(headerBox.top),
        air: Math.round(first.getBoundingClientRect().top - headerBox.bottom),
      };
    });
    if (extension === null) throw new Error("the extension page did not lay out");
    expect(extension.headerTop).toBe(0);
    expect(extension.air).toBe(16);

    // Settings, whose content is a flex column with scrollers of its own: the header is still
    // the row at the window's edge, and the intro it leads still starts under it.
    const settings = await pageRow("/settings");
    if (settings === null) throw new Error("the settings page did not lay out");
    expect(settings.headerTop).toBe(0);
    expect(settings.air).toBe(16);
  },
  60_000,
);

test.skipIf(!usable)(
  "the tab row wraps to two rows and the chrome stays one sticky block",
  async () => {
    // A change whose tab row cannot fit one line at this width: the change's three views, the
    // separator, four windows' tabs and "+".

    const page = await openDashboard(WRAP.id, { width: 900, height: 420 });
    const titleRow = page.locator(".change-bar");
    const tabsRow = page.locator(".change-tabs");
    const tabs = page.locator(".window-tabs .window-tab");
    // Four windows and "+": five window tabs, once the app's window list has loaded.
    await page.waitForFunction(() => document.querySelectorAll(".window-tab").length >= 5);

    // The title row is one title bar; the row under it is the one the tabs wrap in.
    const title = await titleRow.boundingBox();
    if (!title) throw new Error("the title row did not lay out");
    expect(Math.round(title.height)).toBe(TITLE_BAR_HEIGHT);
    const tops = await tabs.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    // More windows than fit: the tabs wrap, and the row is taller than the title bar.
    // How many rows the tabs *want* depends on their names; the contract is that they wrap
    // and that the row grows with them.
    expect(new Set(tops).size).toBeGreaterThanOrEqual(2);
    const row = await tabsRow.boundingBox();
    if (!row) throw new Error("the tab row did not lay out");
    expect(row.height).toBeGreaterThan(TITLE_BAR_HEIGHT);

    // One bar: the views and the windows are items of the same row, so the second line begins
    // at the row's own left edge rather than staying indented under the views. Nothing inside
    // the row scrolls — the row itself is what grows.
    const lines = await tabsRow.evaluate((el) => {
      const rowLeft = el.getBoundingClientRect().left;
      const padding = Number.parseFloat(getComputedStyle(el).paddingLeft);
      const items = [...el.querySelectorAll<HTMLElement>(".window-tab")].map((tab) =>
        tab.getBoundingClientRect(),
      );
      const secondLine = items.filter((box) => Math.round(box.top) > Math.round(items[0]!.top));
      return {
        left: Math.round(Math.min(...secondLine.map((box) => box.left)) - rowLeft),
        padding: Math.round(padding),
        scrollers: [...el.querySelectorAll<HTMLElement>(".window-tabs")].filter(
          (box) => getComputedStyle(box).overflowY === "auto" || box.scrollHeight > box.clientHeight,
        ).length,
      };
    });
    expect(lines.left).toBeLessThanOrEqual(lines.padding + 1);
    expect(lines.scrollers).toBe(0);

    // At a narrow width the tabs keep wrapping inside the row instead of hiding past its edge.
    await page.setViewportSize({ width: 360, height: 420 });
    const wide = await tabsRow.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth + 1);
    await page.setViewportSize({ width: 900, height: 420 });

    // The regression the shared sticky wrapper exists to prevent: with two rows, a hard-coded
    // second offset would leave the tab row at one title bar instead of under the taller row.
    const scrolled = await page.evaluate(() => {
      const scroller = [
        ...document.querySelectorAll<HTMLElement>(".column, .content, .change-panel .widgets-fieldset"),
      ].find((element) => element.scrollHeight > element.clientHeight + 1);
      if (scroller === undefined) return false;
      scroller.scrollBy(0, 400);
      return scroller.scrollTop > 0;
    });
    expect(scrolled).toBe(true);
    const stoppedTitle = await titleRow.boundingBox();
    const stoppedTabs = await tabsRow.boundingBox();
    if (!stoppedTitle || !stoppedTabs) throw new Error("the chrome did not lay out");
    expect(stoppedTitle.y).toBe(title.y);
    expect(Math.abs(stoppedTabs.y - (stoppedTitle.y + stoppedTitle.height))).toBeLessThanOrEqual(1);

    // The change's Actions menu is the title row's: it opens below its button, over the tab row,
    // and the choice is clickable there.
    const actions = page.locator(".change-bar .menu > button.actions");
    await actions.click();
    const items = page.locator(".change-bar .menu-items");
    await items.waitFor();
    const [button, dropdown] = await Promise.all([actions.boundingBox(), items.boundingBox()]);
    if (!button || !dropdown) throw new Error("the actions menu did not lay out");
    expect(Math.abs(dropdown.y - (button.y + button.height)) - 4).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await items.waitFor({ state: "hidden" });
  },
  60_000,
);

test.skipIf(!usable)(
  "away from a change, the column's line starts under the title row",
  async () => {
    // Only a change's bar has the tab row under its title row; every other page's bar is the title
    // row alone, and the line meets that row's own line.
    const page = await open("/");
    await page.waitForSelector(".sidebar");
    expect(await page.locator(".change-chrome").count()).toBe(0);
    expect(await columnEdgeTop(page)).toBe(TITLE_BAR_HEIGHT);
  },
  60_000,
);

test.skipIf(!usable)(
  "the dashboard fills the window even when the tab row wraps",
  async () => {
    // The case viewport arithmetic got wrong: the windows' tabs wrap to a second row, so the cards'
    // room is less than a one-row constant assumes. The fill is the flex chain's, so the chrome
    // costs the cards exactly its own height and the page stays inside the window.
    const page = await openDashboard(FILL.id, { width: 1280, height: 1000 });
    await page.waitForSelector(".widget");
    await page.waitForFunction(() => document.querySelectorAll(".window-tab").length >= 7);

    // Wrapped: this is the case a one-row constant would have got wrong.
    const tops = await page
      .locator(".window-tab")
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBeGreaterThanOrEqual(2);

    // The window is the height authority at any chrome height, not only the height this
    // machine's font metrics happen to produce: grow the rows beyond the wrapped case before
    // measuring, so the assertion holds where the CI's fonts wrap further than a Mac's.
    await page.addStyleTag({
      content: ".change-tabs .window-tab { padding-block: 40px; }",
    });
    await settleLayout(page);

    // Nothing is pushed past the window: no phantom scrollbar from the chrome.
    const [scrollHeight, innerHeight] = await page.evaluate(() => [
      document.documentElement.scrollHeight,
      window.innerHeight,
    ]);
    expect(scrollHeight).toBeLessThanOrEqual(innerHeight);

    // And in a wide panel the dashboard — one list — still ends at the panel's bottom edge: what
    // does not fit scrolls inside it rather than past the window.
    await page.locator(".change-body").evaluate((body) => {
      (body as HTMLElement).style.setProperty("--panel-width", "720px");
    });
    await settleLayout(page);
    const [dashboard, panel] = await Promise.all([
      page.locator(".change-panel .widgets-fieldset").boundingBox(),
      page.locator(".change-panel").boundingBox(),
    ]);
    if (!dashboard || !panel) throw new Error("the dashboard did not lay out");
    expect(Math.abs(dashboard.y + dashboard.height - (panel.y + panel.height))).toBeLessThanOrEqual(2);
  },
  60_000,
);

test.skipIf(!usable)(
  "in the app window the row is also the window's chrome",
  async () => {
    // The host bridge is what says the page is inside the app window (packages/ui-corvi/src/domain/host.ts), and only
    // then is the first row chrome as well: what you drag the window by, and clear of the traffic
    // lights the main process placed in it (docs/manual/interface.md). Injected rather than
    // driven through Electron, because the page's half of the contract is what is being checked — the
    // lights' pixels are the main process's, and only a real window has those.
    const page = await open(`/changes/${CHANGE.id}`, {}, { init: macBridge });
    // Listening from the start of a load: a bridge missing a method throws on mount.
    const complaints: string[] = [];
    page.on("pageerror", (e) => complaints.push(e.message));
    await page.reload({ waitUntil: "domcontentloaded" });
    const title = page.locator(".change-bar");
    await title.locator(".change-name").waitFor();
    const region = (sel: string): Promise<string> =>
      page
        .locator(sel)
        .first()
        .evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-app-region"))
        .then((value) => value.trim());

    // The title row is what you drag the window by; everything you can click in it stays a
    // control. The tab row under it is not part of the drag region at all.
    expect(await region(".change-bar")).toBe("drag");
    expect(await region(".change-bar .menu > button")).toBe("no-drag");
    expect(await region(".change-tabs")).not.toBe("drag");
    // The name is the row's, not a button: renaming is the Actions menu's entry.
    expect(await title.locator(".change-name").count()).toBe(1);
    expect(await title.locator(".change-id").count()).toBe(0);
    expect(await title.locator(".change-branch").count()).toBe(1);

    // The brand row: the raven and the name, and no control of its own — the row the window
    // drags by. All of it clears the lights.
    const brand = page.locator(".sidebar > .band");
    const logo = await brand.locator(".brand-logo").boundingBox();
    const [sidebar, band] = await Promise.all([page.locator(".sidebar").boundingBox(), brand.boundingBox()]);
    if (!logo || !sidebar || !band) throw new Error("the sidebar did not lay out");
    expect((await brand.locator(".brand-name").innerText()).trim()).toBe("Corvi");
    expect(logo.x).toBeGreaterThanOrEqual(TRAFFIC_LIGHTS.inset);
    expect(await brand.locator("button").count()).toBe(0);
    expect(sidebar.width).toBeGreaterThanOrEqual(TRAFFIC_LIGHTS.inset + 160);
    expect(await region(".sidebar > .band")).toBe("drag");

    // The switcher is a compact pill at the right of the Workspace heading's row, below the
    // changes: one line, so the column reads top to bottom.
    const switcher = page.locator(".sidebar .workspace-row button.workspace");
    const switcherBox = await switcher.boundingBox();
    const workspaceRow = await page.locator(".sidebar .workspace-row").boundingBox();
    if (!switcherBox || !workspaceRow) throw new Error("the workspace row did not lay out");
    expect(switcherBox.width).toBeLessThan(sidebar.width / 2);
    expect(switcherBox.x).toBeGreaterThan(workspaceRow.x + workspaceRow.width / 2);
    expect(switcherBox.x + switcherBox.width).toBeLessThanOrEqual(workspaceRow.x + workspaceRow.width + 1);

    // The column's line runs the edge under the change's bar: the bar — the title row and the
    // tab row — runs across the window, so the line leaves it alone and starts where the bar's
    // own line is. It is a layer of the page's background, where the bar's rounded corner meets
    // it, and the column draws no second one beside it.
    const column = page.locator(".sidebar");
    expect(await column.evaluate((el) => getComputedStyle(el).borderRightWidth)).toBe("0px");
    expect(await column.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe("none");
    expect(
      await page.locator(".app-body > .content").evaluate((el) => getComputedStyle(el).backgroundImage),
    ).toContain("linear-gradient");
    const chromeBottom = await page
      .locator(".change-chrome")
      .evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
    expect(await columnEdgeTop(page)).toBe(chromeBottom);

    // The switcher's list opens below its row and inside the window rather than past its edge.
    await switcher.click();
    const menu = await page.locator(".workspace-row .menu-items").boundingBox();
    if (!menu) throw new Error("the workspace menu did not open");
    const viewport = await page.evaluate(() => window.innerWidth);
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(viewport);
    expect(menu.y).toBeGreaterThan(switcherBox.y);
    expect(complaints).toEqual([]);
  },
  60_000,
);
