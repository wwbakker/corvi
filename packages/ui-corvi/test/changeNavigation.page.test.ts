import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { ShelfDto } from "@corvi/contracts/shelves";
import { budget, waitFor } from "@corvi/test-support/wait";
import { fakeChanges, type FakeChanges } from "./page/changes.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * Getting around a change and between changes: the strip of views, the view a change comes back on,
 * the state and Actions menus in its title row, and the navigation column as a drawer on a narrow
 * window. Two changes, neither with a terminal window. How a view sits beside a terminal is in
 * `page.test.ts`.
 */
const { usable, open } = await usePageHarness("change-navigation");

const ONE = { id: "PROJ-1", title: "First change", state: "Implementation" } as const;
const TWO = { id: "PROJ-2", title: "Second change", state: "Implementation" } as const;

const openChange = async (
  path = `/changes/${ONE.id}`,
  viewport?: { readonly width: number; readonly height: number },
): Promise<{ readonly page: Page; readonly changes: FakeChanges }> => {
  const changes = fakeChanges([ONE, TWO]);
  const page = await open(
    path,
    {
      answers: {
        "/api/terminals": {},
        // The Files view of a change with nothing shelved.
        [`/api/ext/review/changes/${ONE.id}/shelves`]: [] satisfies ShelfDto[],
      },
      handle: changes.handle,
    },
    viewport === undefined ? {} : { viewport },
  );
  return { page, changes };
};

test.skipIf(!usable)(
  "the state selector speaks the record's vocabulary",
  async () => {
    const { page } = await openChange();
    const stateMenu = page.locator(".change-bar .menu > button").first();
    await stateMenu.click();
    const options = (await page.locator(".change-bar .menu-items button").allInnerTexts()).map((s) =>
      s.trim(),
    );
    // The words are the record's: the rename of record format v2 reaches the page.
    expect(options).toContain("Implementation");
    expect(options).toContain("Verification");
    expect(options).not.toContain("In Progress");
    expect(options).not.toContain("Awaiting Review");
  },
  60_000,
);

test.skipIf(!usable)(
  "the views run down the right edge, and have the page while the change has nothing open",
  async () => {
    // The change's views are a strip down the page's right edge (the windows have the row under
    // the title). This change has no window and no browser tab, so there is nothing for a view to
    // sit beside: whichever is open has the page, and it cannot be hidden. How a view sits beside a
    // terminal is the UI's own page test (packages/ui-corvi/test/page.test.ts).
    const { page } = await openChange();
    await page.locator(".tool-strip .tool-tab").first().waitFor();
    // The extension's view is part of the strip the server tells the page about; the first
    // button can paint before that answer arrives. Wait for the strip, not just its first item.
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
    expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Plan");
    await page.locator(".change-body.panel-full .change-panel").waitFor({ timeout: budget(15_000) });
    expect(await page.getByRole("button", { name: "Hide Plan" }).count()).toBe(0);

    const review = page.locator('.tool-strip .tool-tab[title="Files"]');
    await review.click();
    await page.waitForURL(`**/changes/${ONE.id}/review`);
    expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Files");
    expect(await page.locator(".change-main").getAttribute("hidden")).not.toBeNull();
    // The terminal is hidden, so no window tab is current: there is one answer to "where am I".
    expect(await page.locator(".change-tabs .window-tab.current").count()).toBe(0);

    // The open view's button again leaves it open.
    await review.click();
    expect(new URL(page.url()).pathname).toBe(`/changes/${ONE.id}/review`);
    expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Files");
  },
  60_000,
);

test.skipIf(!usable)(
  "a change opens on its plan, and comes back on the view you left",
  async () => {
    // The memory is the page's own: remembered while it lives, and a fresh page — or a restart of
    // the app — opens the plan again (packages/ui-corvi/src/app-root/remember.ts).
    const { page } = await openChange("/");
    await page.waitForSelector(".change-card");
    await page.locator(".change-card", { hasText: TWO.title }).click();
    await page.waitForURL(`**/changes/${TWO.id}`);
    expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Plan");

    await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
    await page.waitForURL(`**/changes/${TWO.id}/dashboard`);

    // Leave for home and come back: the view you left, not the plan again.
    await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
    await page.waitForSelector(".change-card");
    await page.locator(".change-card", { hasText: TWO.title }).click();
    await page.waitForURL(`**/changes/${TWO.id}/dashboard`);
    expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Dashboard");

    // No view is remembered too: coming back lands on the terminal alone, not on the last view.
    await page.goto(new URL(`/changes/${TWO.id}/terminals`, page.url()).href, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForSelector(".change-tabs");
    await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
    await page.waitForSelector(".change-card");
    await page.locator(".change-card", { hasText: TWO.title }).click();
    await page.waitForURL(`**/changes/${TWO.id}/terminals`);
  },
  60_000,
);

test.skipIf(!usable)(
  "the name is renamed from the actions menu",
  async () => {
    // Renaming is an action in the change's own row (docs/manual/interface.md): the menu's
    // Rename change opens a field beside the state and the actions, and what it is given is what the
    // column's entry and the window's title say afterwards.
    const { page, changes } = await openChange();
    await page.locator(".change-bar .change-name").waitFor();

    await page.locator(".change-bar button", { hasText: "Actions" }).click();
    await page.getByRole("button", { name: "Rename change" }).click();
    const input = page.locator(".change-bar input.subject");
    await input.waitFor();
    await input.fill("A name of my own");
    await input.press("Enter");

    await page.locator(".sidebar .entry.change .subject", { hasText: "A name of my own" }).waitFor();
    expect(await page.title()).toBe("A name of my own");
    expect(changes.get(ONE.id)?.title).toBe("A name of my own");
  },
  60_000,
);

test.skipIf(!usable)(
  "a narrow window hides the navigation behind a drawer",
  async () => {
    const { page } = await openChange(`/changes/${ONE.id}/dashboard`, { width: 600, height: 800 });
    await page.waitForSelector(".widget");

    // The column is out of the flow: the content owns the window, rather than sitting under it.
    const [content, sidebar, viewport] = await Promise.all([
      page.locator(".content").boundingBox(),
      // Its own rect, not Playwright's boundingBox: a hidden element has no visible box, and the
      // closed drawer is deliberately hidden.
      page.locator(".sidebar").evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      }),
      page.evaluate(() => document.documentElement.clientWidth),
    ]);
    if (!content || !sidebar) throw new Error("the narrow layout did not lay out");
    expect(Math.abs(content.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(content.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(content.width - viewport)).toBeLessThanOrEqual(1);
    // Off-screen, and out of the tab order and the accessibility tree with it.
    expect(sidebar.x + sidebar.width).toBeLessThanOrEqual(1);
    expect(await page.locator(".sidebar").evaluate((el) => getComputedStyle(el).visibility)).toBe("hidden");

    // The toggle opens the drawer, and the backdrop comes with it. The toggle stays clickable above
    // both, and says which state it is in.
    const toggle = page.locator(".drawer-toggle");
    expect(await toggle.isVisible()).toBe(true);
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    await toggle.click();
    await page.locator(".drawer-backdrop").waitFor();
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    const drawer = await page.locator(".sidebar").boundingBox();
    if (!drawer) throw new Error("the drawer did not lay out");
    expect(Math.abs(drawer.x)).toBeLessThanOrEqual(1);
    expect(await page.locator(".sidebar").evaluate((el) => getComputedStyle(el).visibility)).toBe("visible");
    // An open drawer owns the scroll.
    expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe("hidden");

    // The toggle closes it too: a second click puts it away.
    await toggle.click();
    await page.locator(".drawer-backdrop").waitFor({ state: "detached" });
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");

    // Open it again for the Escape check.
    await toggle.click();
    await page.locator(".drawer-backdrop").waitFor();

    // Escape closes it: the backdrop goes, the toggle says so, and the scroll comes back.
    await page.keyboard.press("Escape");
    await page.locator(".drawer-backdrop").waitFor({ state: "detached" });
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe("hidden");

    // A backdrop click closes it too.
    await toggle.click();
    await page.locator(".drawer-backdrop").waitFor();
    await page.locator(".drawer-backdrop").click({ position: { x: 550, y: 700 } });
    await page.locator(".drawer-backdrop").waitFor({ state: "detached" });

    // Clicking a change in the drawer goes there and closes the drawer behind it.
    await toggle.click();
    await page.locator(".drawer-backdrop").waitFor();
    await page.locator(".sidebar .entry.change", { hasText: TWO.title }).click();
    await page.locator(".drawer-backdrop").waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toContain(TWO.id);

    // A resize above the breakpoint closes an open drawer, puts the column back in the flow, and
    // takes the toggle away.
    await toggle.click();
    await page.locator(".drawer-backdrop").waitFor();
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.locator(".drawer-backdrop").waitFor({ state: "detached" });
    await page.locator(".drawer-toggle").waitFor({ state: "hidden" });
    expect(await toggle.isVisible()).toBe(false);
    const [wideSidebar, wideContent] = await Promise.all([
      page.locator(".sidebar").boundingBox(),
      page.locator(".content").boundingBox(),
    ]);
    if (!wideSidebar || !wideContent) throw new Error("the wide layout did not lay out");
    expect(wideContent.x).toBeGreaterThanOrEqual(wideSidebar.x + wideSidebar.width - 1);

    // On the terminal page the toggle sits clear of the window's first tab.
    await page.setViewportSize({ width: 600, height: 800 });
    await page.goto(new URL(`/changes/${ONE.id}/terminals`, page.url()).href, {
      waitUntil: "domcontentloaded",
    });
    const firstTab = page.locator(".change-tabs .window-tab").first();
    await firstTab.waitFor();
    const [toggleBox, tabBox] = await Promise.all([
      page.locator(".drawer-toggle").boundingBox(),
      firstTab.boundingBox(),
    ]);
    if (!toggleBox || !tabBox) throw new Error("the terminal chrome did not lay out");
    expect(toggleBox.x + toggleBox.width).toBeLessThanOrEqual(tabBox.x + 1);
  },
  60_000,
);
