import { expect, test } from "bun:test";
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

const { usable, open } = await usePageHarness("ui-corvi-page");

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
          tabs: [{ id: "review", title: "Changes", extension: "review", layout: "full" }],
        },
        [`/api/ext/review/changes/${CHANGE.id}/shelves`]: [] satisfies ShelfDto[],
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
    expect(await page.locator(".change-panel-resize").count()).toBe(1);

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
    await page.locator('.tool-strip .tool-tab[title="Changes"]').click();
    await page
      .locator('.stub-terminal[data-visible="false"]')
      .waitFor({ state: "attached", timeout: budget(5_000) });
    expect(await page.locator(".change-main").getAttribute("hidden")).not.toBeNull();
    expect(await page.locator(".change-panel-resize").count()).toBe(0);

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
  "dragging the panel's edge resizes it within its limits, and the width is remembered",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/plan`);
    const handle = page.locator(".change-panel-resize");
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
    expect(await page.locator(".change-panel-resize").count()).toBe(0);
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
  "the dashboard is two columns in a wide panel and one scrolling column in a narrow one",
  async () => {
    // A card in the documents column: only a dashboard with something on both sides splits, and
    // the status side always has the completion card.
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
    const columns = (): Promise<number> =>
      page
        .locator(".change-panel .widgets")
        .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length);
    const setWidth = async (width: number): Promise<void> => {
      await page.locator(".change-body").evaluate((body, w) => {
        (body as HTMLElement).style.setProperty("--panel-width", `${String(w)}px`);
      }, width);
    };
    await setWidth(720);
    await until(columns, 2, budget(5_000));
    await setWidth(400);
    await until(columns, 1, budget(5_000));
    expect(
      await page
        .locator(".change-panel .widgets-fieldset")
        .evaluate((fieldset) => getComputedStyle(fieldset).overflowY),
    ).toBe("auto");
  },
  60_000,
);

test.skipIf(!usable)(
  "opening and hiding a view from the strip or its header hands the focus back to the pane",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/terminals`);
    const pane = page.locator(".stub-terminal");
    await pane.waitFor({ timeout: budget(15_000) });
    let requests = Number(await pane.getAttribute("data-focus-request"));
    /** The pane was asked to take the keyboard back once more than before. */
    const askedAgain = async (): Promise<void> => {
      requests += 1;
      await page
        .locator(`.stub-terminal[data-focus-request="${requests}"]`)
        .waitFor({ timeout: budget(5_000) });
    };
    const plan = page.locator('.tool-strip .tool-tab[title="Plan"]');

    // Opening a view from the strip: the click took the keyboard, and the terminal is still beside it.
    await plan.click();
    await page.locator(".change-panel").waitFor({ timeout: budget(5_000) });
    await askedAgain();

    // Hiding it with the header's button.
    await page.getByRole("button", { name: "Hide Plan" }).click();
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });
    await askedAgain();

    // Hiding it with the open view's own button in the strip.
    await plan.click();
    await page.locator(".change-panel").waitFor({ timeout: budget(5_000) });
    await askedAgain();
    await plan.click();
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });
    await askedAgain();
  },
  60_000,
);

test.skipIf(!usable)(
  "the change's menu opens the slot's cheat sheet, and closing it hands the focus back to the pane",
  async () => {
    const page = await open(`/changes/${CHANGE.id}/terminals`);
    const pane = page.locator(".stub-terminal");
    await pane.waitFor({ timeout: budget(15_000) });
    const before = Number(await pane.getAttribute("data-focus-request"));
    await page.locator(".change-bar button", { hasText: "Actions" }).click();
    await page.getByRole("button", { name: "terminal cheat sheet" }).click();
    const sheet = page.locator(".stub-cheat-sheet");
    await sheet.waitFor({ timeout: budget(5_000) });
    await sheet.getByRole("button", { name: "close" }).click();
    await sheet.waitFor({ state: "detached", timeout: budget(5_000) });
    // The sheet is modal, so the browser moved the focus into it: closing asks the pane to take it back.
    await page
      .locator(`.stub-terminal[data-focus-request="${before + 1}"]`)
      .waitFor({ timeout: budget(5_000) });
  },
  60_000,
);
