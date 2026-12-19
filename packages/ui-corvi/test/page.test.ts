import { expect, test } from "bun:test";
import type { TreeListing } from "@corvi/contracts/files";
import type { WidgetDto } from "@corvi/contracts/api";
import type { ShelfDto } from "@corvi/contracts/shelves";
import { budget, until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, TERMINAL_URL, WINDOW, WINDOWS, type FakeHandler } from "./page/server.ts";

/**
 * The Corvi UI through a real browser, on its own test page: the whole UI with a stub in its
 * terminal slot (`test/page/main.tsx`), against a small fake of the API (`test/page/server.ts`), and
 * no Corvi server. What the UI hands the terminal it composes, and that the change page reaches
 * it. The app's own page tests, against the real server and with the real terminal, are
 * `tests/integration/e2e/`.
 *
 * Skipped where the browser is missing.
 */

const { usable, open, fake } = await usePageHarness("ui-corvi-page");

/** Choosing a window tab: the terminal answers with its windows. */
const chooseWindow: FakeHandler = (request) =>
  request.method === "POST" && request.path === `/api/changes/${CHANGE.id}/terminal/windows`
    ? WINDOWS
    : undefined;

test.skipIf(!usable)(
  "the home page lists the change the server has",
  async () => {
    const page = await open("/");
    await page
      .getByText(CHANGE.title)
      .first()
      .waitFor({ timeout: budget(15_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "the change's terminal view mounts the slot's pane on the active window's session",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/terminals`);
    const pane = page.locator(".stub-terminal");
    await pane.waitFor({ timeout: budget(15_000) });
    expect(await pane.getAttribute("data-role")).toBe("change");
    expect(await pane.getAttribute("data-change")).toBe(CHANGE.id);
    expect(await pane.getAttribute("data-url")).toBe(TERMINAL_URL);
    expect(await pane.getAttribute("data-session")).toBe(WINDOW.pane);
    expect(await pane.getAttribute("data-visible")).toBe("true");
    expect(await pane.getAttribute("data-platform")).toBe("linux");
    // The pane reads the UI's monospace stack: the slot carries the page's fonts, not the pane's own.
    expect(await pane.getAttribute("data-font")).not.toBe("");
    // The window the pane shows is the tab the UI draws for it.
    await page.locator(".window-tab", { hasText: WINDOW.label }).waitFor({ timeout: budget(5_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "a view opens beside the terminal, and a view that needs the width hides it without unmounting",
  async () => {
    // The review extension's tab, as the server lists it: a diff needs the width.
    const page = await open(`/changes/${CHANGE.id}/terminals`, {
      answers: {
        [`/api/changes/${CHANGE.id}/tabs`]: {
          tabs: [{ id: "review", title: "Files", extension: "review", layout: "full" }],
        },
        [`/api/ext/review/changes/${CHANGE.id}/shelves`]: [] satisfies ShelfDto[],
        "/api/files/list": { entries: [] } satisfies TreeListing,
      },
      handle: chooseWindow,
    });
    const pane = page.locator(".stub-terminal");
    await pane.waitFor({ timeout: budget(15_000) });
    expect(await page.locator(".change-panel").count()).toBe(0);

    // A split view: the panel beside the terminal, which stays visible.
    await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
    await page.locator(".change-panel").waitFor({ timeout: budget(5_000) });
    expect(await page.locator('.stub-terminal[data-visible="true"]').count()).toBe(1);
    expect(await page.locator(".change-body > .resize-edge").count()).toBe(1);

    // The panel says which view it is.
    expect(await page.locator(".change-panel-header h2").textContent()).toBe("Plan");

    // Another split view takes the panel's place: the terminal stays beside it.
    await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
    await page.locator(".change-panel .widgets").waitFor({ timeout: budget(5_000) });
    expect(await page.locator(".change-panel-header h2").textContent()).toBe("Dashboard");
    expect(await page.locator('.stub-terminal[data-visible="true"]').count()).toBe(1);

    // The header's hide button closes the panel, as the open view's button does.
    await page.getByRole("button", { name: "Hide Dashboard" }).click();
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });
    expect(new URL(page.url()).pathname).toBe(`/changes/${CHANGE.id}/terminals`);

    // The open view's button again hides the panel.
    await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
    await page.locator(".change-panel").waitFor({ timeout: budget(5_000) });
    await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });

    // A full-page view: the shells live on — hidden, not unmounted, and told so.
    await page.locator('.tool-strip .tool-tab[title="Files"]').click();
    await page
      .locator('.stub-terminal[data-visible="false"]')
      .waitFor({ state: "attached", timeout: budget(5_000) });
    expect(await page.locator(".change-main").getAttribute("hidden")).not.toBeNull();
    expect(await page.locator(".change-body > .resize-edge").count()).toBe(0);
    // It has nothing to maximize, so no header: its button in the strip names it, and hides it.
    expect(await page.locator(".change-panel-header").count()).toBe(0);
    const inset = await page.evaluate(() => {
      const top = (selector: string): number =>
        document.querySelector(selector)?.getBoundingClientRect().top ?? Number.NaN;
      return Math.round(top(".local .files") - top(".change-panel"));
    });
    expect(inset).toBe(14);
    await page.locator('.tool-strip .tool-tab[title="Files"]').click();
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });
    await page.locator('.tool-strip .tool-tab[title="Files"]').click();
    await page.locator(".local").waitFor({ timeout: budget(5_000) });

    // Choosing a window gives the page back to the terminal.
    await page.locator(".window-tab[data-window-index]").first().click();
    await page
      .locator('.stub-terminal[data-visible="true"]')
      .waitFor({ state: "attached", timeout: budget(5_000) });
    expect(await page.locator(".change-panel").count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a maximized view hides the terminal without unmounting it, until it is restored, hidden or a window is picked",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/plan`, { handle: chooseWindow });
    const full = page.locator(".change-body.panel-full .change-panel");
    const split = page.locator(".change-body.panel-split .change-panel");
    const hiddenPane = page.locator('.stub-terminal[data-visible="false"]');
    await split.waitFor({ timeout: budget(15_000) });

    await page.getByRole("button", { name: "Maximize Plan" }).click();
    await full.waitFor({ timeout: budget(5_000) });
    await hiddenPane.waitFor({ state: "attached", timeout: budget(5_000) });
    expect(await page.locator(".change-body > .resize-edge").count()).toBe(0);

    // Another view opens maximized too, and Restore puts it beside the terminal.
    await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
    await page.getByRole("button", { name: "Restore Dashboard" }).waitFor({ timeout: budget(5_000) });
    expect(await full.count()).toBe(1);
    await page.getByRole("button", { name: "Restore Dashboard" }).click();
    await split.waitFor({ timeout: budget(5_000) });
    expect(await page.locator('.stub-terminal[data-visible="true"]').count()).toBe(1);

    // Picking a window shows the terminal, with the view still beside it.
    await page.getByRole("button", { name: "Maximize Dashboard" }).click();
    await full.waitFor({ timeout: budget(5_000) });
    await page.locator(".window-tab[data-window-index]").first().click();
    await split.waitFor({ timeout: budget(5_000) });
    expect(new URL(page.url()).pathname).toBe(`/changes/${CHANGE.id}/dashboard`);

    // Hiding a maximized view ends it: the next one opens beside the terminal.
    await page.getByRole("button", { name: "Maximize Dashboard" }).click();
    await full.waitFor({ timeout: budget(5_000) });
    await page.getByRole("button", { name: "Hide Dashboard" }).click();
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });
    await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
    await split.waitFor({ timeout: budget(5_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "the leader's J maximizes the open view and restores it, and is not there when no view is open",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/plan`);
    await page.getByRole("button", { name: "Maximize Plan" }).waitFor({ timeout: budget(15_000) });
    const key = page.locator(".leader-key", { hasText: /^J$/i });
    for (const layout of ["full", "split"]) {
      await page.keyboard.press("Control+Space");
      await key.waitFor({ timeout: budget(5_000) });
      await page.keyboard.press("j");
      await page.locator(`.change-body.panel-${layout} .change-panel`).waitFor({ timeout: budget(5_000) });
      await page.locator(".leader-layer").waitFor({ state: "detached", timeout: budget(5_000) });
    }

    await page.getByRole("button", { name: "Hide Plan" }).click();
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });
    await page.keyboard.press("Control+Space");
    await page.locator(".leader-key", { hasText: /^A$/i }).waitFor({ timeout: budget(5_000) });
    expect(await key.count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a change with nothing open shows the last opened view over the whole page",
  async () => {
    let windows = WINDOWS;
    const page = await open(`/changes/${CHANGE.id}/dashboard`, {
      handle: (request) => {
        if (request.path === "/api/terminals") return { [CHANGE.id]: windows };
        if (request.method === "POST" && request.path === `/api/changes/${CHANGE.id}/terminal/windows`) {
          windows = [];
          return windows;
        }
        return undefined;
      },
    });
    const full = page.locator(".change-body.panel-full .change-panel");
    await page.getByRole("button", { name: "Hide Dashboard" }).click({ timeout: budget(15_000) });
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });

    // The last window closes: the view that was open takes the terminal's place.
    await page.locator(".window-tab[data-window-index]").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close" }).click();
    await full.waitFor({ timeout: budget(5_000) });
    expect(await page.locator(".change-panel-header h2").textContent()).toBe("Dashboard");
    expect(new URL(page.url()).pathname).toBe(`/changes/${CHANGE.id}/terminals`);

    // There is nothing behind it: no button to hide or maximize it, and its own leaves it open.
    expect(await page.locator(".change-panel-header button").count()).toBe(0);
    await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
    expect(await page.locator(".change-panel-header h2").textContent()).toBe("Dashboard");
    for (const view of ["Plan", "Dashboard"]) {
      await page.locator(`.tool-strip .tool-tab[title="${view}"]`).click();
      await page.locator(`.change-panel[aria-label="${view}"]`).waitFor({ timeout: budget(5_000) });
      expect(await full.count()).toBe(1);
    }

    // A fresh page remembers no view: the plan.
    await page.goto(new URL(`/changes/${CHANGE.id}/terminals`, page.url()).href);
    await page
      .locator('.change-body.panel-full .change-panel[aria-label="Plan"]')
      .waitFor({ timeout: budget(15_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "a view shown as the plan while the tabs are unread does not replace the last opened one",
  async () => {
    let windows = WINDOWS;
    const page = await open(`/changes/${CHANGE.id}/dashboard`, {
      handle: (request) => {
        if (request.path === `/api/changes/${CHANGE.id}/tabs`)
          return Response.json({ error: "not now" }, { status: 500 });
        return request.path === "/api/terminals" ? { [CHANGE.id]: windows } : undefined;
      },
    });
    const title = page.locator(".change-panel-header h2");
    await page.locator('.change-panel[aria-label="Dashboard"]').waitFor({ timeout: budget(15_000) });
    // An extension's view by its URL, as Back would reach it: the plan stands in until the tabs say.
    await page.evaluate((path) => {
      history.pushState(null, "", path);
      dispatchEvent(new PopStateEvent("popstate"));
    }, `/changes/${CHANGE.id}/review`);
    await page.getByRole("button", { name: "Hide Plan" }).click({ timeout: budget(5_000) });
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });

    windows = [];
    fake().push("windows");
    await page.locator(".change-body.panel-full .change-panel").waitFor({ timeout: budget(5_000) });
    expect(await title.textContent()).toBe("Dashboard");
  },
  60_000,
);

test.skipIf(!usable)(
  "a window arriving in a change with nothing open shows beside the open view",
  async () => {
    let windows: typeof WINDOWS = [];
    const page = await open(`/changes/${CHANGE.id}/plan`, {
      handle: (request) => (request.path === "/api/terminals" ? { [CHANGE.id]: windows } : undefined),
    });
    const panel = page.locator(".change-body.panel-full .change-panel");
    await panel.waitFor({ timeout: budget(15_000) });
    // The same element before and after: what is being typed in the view is not lost.
    await panel.evaluate((element) => element.setAttribute("data-kept", ""));
    windows = WINDOWS;
    fake().push("windows");
    await page
      .locator(".change-body.panel-split .change-panel[data-kept]")
      .waitFor({ timeout: budget(15_000) });
    await page.locator('.stub-terminal[data-visible="true"]').waitFor({ timeout: budget(5_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "a browser tab counts as open: with no window and none picked, the terminal's place says how to open one",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/terminals`, {
      answers: {
        "/api/terminals": {},
        [`/api/changes/${CHANGE.id}/browser`]: { tabs: [{ id: "b1", url: "http://localhost:1/" }] },
      },
    });
    await page.locator(".terminal-empty .hint").waitFor({ timeout: budget(15_000) });
    expect(await page.locator(".change-panel").count()).toBe(0);
    await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
    await page.locator(".change-body.panel-split .change-panel").waitFor({ timeout: budget(5_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "dragging the panel's edge resizes it within its limits, and the width is remembered",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/plan`);
    const handle = page.locator(".change-body > .resize-edge");
    await handle.waitFor({ timeout: budget(15_000) });
    const panelWidth = async (): Promise<number> =>
      Math.round((await page.locator(".change-panel").boundingBox())?.width ?? 0);
    const body = await page.locator(".change-body").boundingBox();
    const strip = await page.locator(".tool-strip").boundingBox();
    const box = await handle.boundingBox();
    if (body === null || strip === null || box === null) throw new Error("the change page did not lay out");
    const y = box.y + box.height / 2;
    const right = strip.x;
    const resizing = (): Promise<boolean> =>
      page.evaluate(() => document.body.classList.contains("resizing"));

    // A right-click is not a drag.
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down({ button: "right" });
    expect(await resizing()).toBe(false);
    await page.mouse.up({ button: "right" });

    // Drag to 500px: the panel follows, and the page is in its resizing state meanwhile.
    await page.mouse.down();
    expect(await resizing()).toBe(true);
    await page.mouse.move(right - 500, y, { steps: 4 });
    await until(panelWidth, 500, budget(5_000));
    // Past the terminal's minimum: held there.
    const widest = Math.round(right - body.x - 240);
    await page.mouse.move(body.x + 10, y, { steps: 4 });
    await until(panelWidth, widest, budget(5_000));
    // Past the panel's own minimum: held there.
    await page.mouse.move(right - 50, y, { steps: 4 });
    await until(panelWidth, 320, budget(5_000));
    await page.mouse.move(right - 480, y, { steps: 4 });
    await page.mouse.up();
    expect(await resizing()).toBe(false);
    await until(panelWidth, 480, budget(5_000));

    // Remembered: the page opened again starts at it.
    await page.reload();
    await page.locator(".change-panel").waitFor({ timeout: budget(15_000) });
    await until(panelWidth, 480, budget(5_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "a page too narrow to split gives every view the whole page, and a window gives it back",
  async () => {
    const page = await open(
      `/changes/${CHANGE.id}/plan`,
      { handle: chooseWindow },
      { viewport: { width: 760, height: 700 } },
    );
    await page.locator(".change-panel").waitFor({ timeout: budget(15_000) });
    // The sidebar takes its share of the window: what is left cannot hold both.
    await page
      .locator('.stub-terminal[data-visible="false"]')
      .waitFor({ state: "attached", timeout: budget(5_000) });
    expect(await page.locator(".change-body > .resize-edge").count()).toBe(0);
    const panel = await page.locator(".change-panel").boundingBox();
    const strip = await page.locator(".tool-strip").boundingBox();
    const body = await page.locator(".change-body").boundingBox();
    if (panel === null || strip === null || body === null) throw new Error("the change page did not lay out");
    // The strip stays on screen, at the body's edge, with the panel filling the rest.
    expect(Math.round(strip.x + strip.width)).toBe(Math.round(body.x + body.width));
    expect(Math.round(panel.x)).toBe(Math.round(body.x));

    // Choosing a window is a terminal to look at: the view gives the page back.
    await page.locator(".window-tab[data-window-index]").first().click();
    await page
      .locator('.stub-terminal[data-visible="true"]')
      .waitFor({ state: "attached", timeout: budget(5_000) });
    expect(await page.locator(".change-panel").count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "the dashboard is one scrolling list at every width, the documents above the status cards",
  async () => {
    // A card in the documents group: it heads the list in a wide panel as in a narrow one, and the
    // status group — which always has the completion card — follows it in the same column.
    const page = await open(`/changes/${CHANGE.id}/dashboard`, {
      answers: {
        [`/api/changes/${CHANGE.id}/cards`]: [
          { name: "notes", title: "Notes", perRepo: false, column: "left" },
        ],
        [`/api/changes/${CHANGE.id}/cards/notes`]: {
          integration: "notes",
          title: "Notes",
          state: "none",
          summary: "",
          items: [],
        } satisfies WidgetDto,
      },
    });
    await page.locator(".change-panel .widgets").waitFor({ timeout: budget(15_000) });
    await page
      .locator(".column.documents .widget")
      .first()
      .waitFor({ timeout: budget(15_000) });
    await page
      .locator(".column.status .widget")
      .first()
      .waitFor({ timeout: budget(15_000) });
    const columns = (): Promise<number> =>
      page
        .locator(".change-panel .widgets")
        .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length);
    const documentsAbove = (): Promise<boolean> =>
      page.locator(".change-panel .widgets").evaluate((grid) => {
        const documents = grid.querySelector(".column.documents")?.getBoundingClientRect();
        const status = grid.querySelector(".column.status")?.getBoundingClientRect();
        if (!documents || !status) return false;
        return status.top >= documents.bottom - 1 && Math.abs(status.left - documents.left) <= 1;
      });
    const setWidth = async (width: number): Promise<void> => {
      await page.locator(".change-body").evaluate((body, w) => {
        (body as HTMLElement).style.setProperty("--panel-width", `${String(w)}px`);
      }, width);
    };
    for (const width of [720, 400]) {
      await setWidth(width);
      await until(columns, 1, budget(5_000));
      await until(documentsAbove, true, budget(5_000));
      expect(
        await page
          .locator(".change-panel .widgets-fieldset")
          .evaluate((fieldset) => getComputedStyle(fieldset).overflowY),
      ).toBe("auto");
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "the notes editor grows with its text from 6 rows to 20, then scrolls",
  async () => {
    // At the top of the dashboard the notes decide where the status cards start: an empty note is
    // short, and a long one stops growing at its cap and scrolls inside.
    const page = await open(`/changes/${CHANGE.id}/dashboard`, {
      answers: {
        [`/api/changes/${CHANGE.id}/widgets`]: {
          widgets: [{ id: "notes", title: "Notes", extension: "notes", column: "left" }],
        },
        [`/api/ext/notes/changes/${CHANGE.id}/notes`]: { text: "" },
      },
      // The server answers a save with the text it wrote.
      handle: (request) => (request.method === "PUT" ? request.body : undefined),
    });
    const editor = page.locator(".column.documents .md-editor");
    await editor.locator(".cm-content").waitFor({ timeout: budget(15_000) });
    const measure = (): Promise<{ height: number; least: number; most: number; scrolls: boolean }> =>
      editor.evaluate((box) => {
        const style = getComputedStyle(box);
        const scroller = box.querySelector(".cm-scroller");
        return {
          height: box.getBoundingClientRect().height,
          least: Number.parseFloat(style.minHeight),
          most: Number.parseFloat(style.maxHeight),
          scrolls: scroller !== null && scroller.scrollHeight > scroller.clientHeight + 1,
        };
      });
    const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1;

    // The load has landed (the placeholder shows) and the layout has settled before the first
    // measurement.
    await editor.locator(".cm-placeholder").waitFor({ timeout: budget(5_000) });
    await until(async () => near((await measure()).height, (await measure()).least), true, budget(5_000));
    const empty = await measure();
    expect(empty.most).toBeGreaterThan(empty.least);
    expect(near(empty.height, empty.least)).toBe(true);
    expect(empty.scrolls).toBe(false);

    await editor.locator(".cm-content").click();
    for (let line = 0; line < 10; line++) await page.keyboard.press("Enter");
    const ten = await measure();
    expect(ten.height).toBeGreaterThan(empty.height + 1);
    expect(ten.height).toBeLessThan(ten.most);
    expect(ten.scrolls).toBe(false);

    for (let line = 0; line < 30; line++) await page.keyboard.press("Enter");
    const forty = await measure();
    expect(near(forty.height, forty.most)).toBe(true);
    expect(forty.scrolls).toBe(true);

    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await until(async () => near((await measure()).height, empty.least), true, budget(5_000));

    // The corner still drags it, and past the cap: a height set by hand stays.
    const box = await editor.boundingBox();
    if (!box) throw new Error("the notes editor went away");
    await page.mouse.move(box.x + box.width - 1, box.y + box.height - 1);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + forty.most + 120, { steps: 10 });
    await page.mouse.up();
    const dragged = await measure();
    expect(dragged.height).toBeGreaterThan(forty.most + 40);
    // Typing again neither snaps it back to the text's height nor to the cap.
    await editor.locator(".cm-content").click();
    await page.keyboard.type("more");
    await page.keyboard.press("Enter");
    expect(near((await measure()).height, dragged.height)).toBe(true);
    // And the saves went through: the server's answer is one the page accepts.
    await page
      .locator(".widget h3 .summary", { hasText: "unsaved" })
      .waitFor({ state: "detached", timeout: budget(5_000) });
  },
  60_000,
);
