import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { budget } from "@corvi/test-support/wait";
import type { TerminalsResponseDto } from "@corvi/contracts/api";
import { THEMES } from "../src/domain/theme.ts";
import { change } from "./page/answers.ts";
import { fakeFileStore } from "./page/files.ts";
import { usePageHarness, type OpenOptions } from "./page/harness.ts";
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

/** The Workflows page's two file lists, so both its tabs and its editors have something to show. */
const workflowFiles = (): FakeHandler => {
  const templates = fakeFileStore("/api/workflow-templates/files", "workflow-templates", [
    { scope: "global", id: "feature", text: TEMPLATE },
  ]);
  const steps = fakeFileStore("/api/workflow-steps/files", "workflow-steps", [
    { scope: "global", id: "plan", text: STEP },
  ]);
  return (request) => templates.handle(request) ?? steps.handle(request);
};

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

const editFirst =
  (list: string, file: string): ((page: Page) => Promise<void>) =>
  async (page) => {
    await page.locator(`${list} .file-row`, { hasText: file }).getByRole("button", { name: "Edit" }).click();
    await page.waitForSelector(`${list}.editing`);
  };

const ROUTES: readonly Route[] = [
  { path: "/" },
  { path: "/actions" },
  { path: "/harnesses" },
  { path: "/subagents" },
  { path: "/workflows/templates" },
  { path: "/workflows/steps" },
  { path: "/workflows/templates", then: editFirst(".workflow-templates-page", "feature.yaml") },
  { path: "/workflows/steps", then: editFirst(".workflow-steps-page", "plan.md") },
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
  const name = `${route.path}${route.then === undefined ? "" : " (editing)"}`;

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
    await page.locator(".sidebar .entry", { hasText: "Actions" }).click();
    await page.locator(".page.actions-page").waitFor();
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
    const page = await openRoute({ path: "/workflows/templates" });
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
