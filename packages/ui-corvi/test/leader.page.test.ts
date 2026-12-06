import { beforeAll, beforeEach, expect, test } from "bun:test";
import type { Page } from "playwright";
import type { ChangeWorkflow, ChangeWorkflowResponseDto } from "@corvi/contracts/change-workflow";
import { fakeChanges } from "./page/changes.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * Leader mode through the page: `Ctrl+Space` lays the column's keys over the controls, the next
 * key goes where its badge says, an unmapped or disabled key does nothing, and an open menu is
 * numbered and unwound one layer at a time. The key assignment itself is pinned in
 * leader.test.ts; this is the way through the mode, which is where the elements, the dialogs and
 * the focus live.
 *
 * The fake keeps the changes (`page/changes.ts`): four started ones and an idea, and what a test
 * or the wizard creates. The mode inside a real terminal, and over the terminal windows' tabs and
 * dialogs, is the app's page test (`leader.page.test.ts` there).
 */
const { usable, open: openPage, fake } = await usePageHarness("leader-page");

const changes = fakeChanges([
  ...["STARTED-1", "STARTED-2", "SELECT-1", "KEYS-1"].map((id) => ({
    id,
    title: `A started change (${id})`,
    state: "Implementation" as const,
  })),
  { id: "LEADER-1", title: "An idea", state: "Ideation" },
]);

let url = "";
beforeAll(() => {
  if (usable) url = fake().url;
});
// Before a test's page is open too: a test may create a change first, as another client would.
beforeEach(() => {
  if (usable) fake().override({ handle: changes.handle });
});

/** A page at `viewport` (the shared one when left out), for `run` to take where it needs. */
const withPage = async (
  run: (page: Page) => Promise<void>,
  viewport?: { readonly width: number; readonly height: number },
): Promise<void> => {
  const page = await openPage("/", { handle: changes.handle }, viewport === undefined ? {} : { viewport });
  await run(page);
};

const open = async (page: Page): Promise<void> => {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".sidebar .list");
};

/** Wait for the column to have read the changes it lists: the list element is there before its
 * rows are, and a selector pressed too early would find nothing to pick. */
const waitForIdeas = (page: Page, count: number): Promise<unknown> =>
  page.waitForFunction(
    (wanted) => document.querySelectorAll('[data-leader-item="ideas"]').length >= wanted,
    count,
    { timeout: 15_000 },
  );

/** The leader's layer as drawn: every cap by label and position, and the boxes around the groups,
 * each saying whether it is the quiet one the caps come with or the numbered one. */
type Layer = {
  readonly keys: readonly { label: string; x: number; y: number; width: number; height: number }[];
  readonly outlines: readonly {
    resting: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
  }[];
};

const layer = (page: Page): Promise<Layer> =>
  page.evaluate(() => {
    const at = (element: Element): { x: number; y: number; width: number; height: number } => {
      const box = element.getBoundingClientRect();
      return {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
    };
    return {
      keys: [...document.querySelectorAll(".leader-key")].map((key) => ({
        label: key.textContent ?? "",
        ...at(key),
      })),
      outlines: [...document.querySelectorAll(".leader-outline")].map((outline) => ({
        resting: outline.classList.contains("rest"),
        ...at(outline),
      })),
    };
  });

/** One cap's placement, waiting until the render that puts it there has happened. */
const capAt = async (page: Page, label: string): Promise<Layer["keys"][number]> => {
  await page.waitForFunction(
    (wanted) => [...document.querySelectorAll(".leader-key")].some((badge) => badge.textContent === wanted),
    label,
    { timeout: 8000 },
  );
  const drawn = await layer(page);
  const cap = drawn.keys.find((key) => key.label === label);
  if (cap === undefined) throw new Error(`no ${label} cap`);
  return cap;
};

test("the column's keys sit on its controls, and the next key goes there", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await open(page);
    // The workspace switcher is in the Workspace section now, not in the brand row.
    expect(await page.locator(".sidebar > .band button").count()).toBe(0);
    expect(await page.locator(".sidebar .workspace-row button.workspace").count()).toBe(1);

    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // The column reads top to bottom: changes, the new idea and its group, the workspace and the
    // pages under it; the bottom row is its own. Wait for the set rather than reading once: a
    // read can land on the commit that is still adding them.
    const columnKeys = ["Q", "W", "E", "T", "Y", "U", "Z", "X"];
    await page.waitForFunction(
      (expected) => {
        const shown = [...document.querySelectorAll(".leader-key")].map((badge) => badge.textContent);
        return expected.every((key) => shown.includes(key));
      },
      columnKeys,
      { timeout: 5000 },
    );

    // A key with nothing mapped leaves the mode on rather than falling through to the page.
    await page.keyboard.press("1");
    expect(await page.locator(".leader-layer").count()).toBe(1);

    // W is the + beside Ideas: it opens the wizard, and the mode ends with the navigation.
    await page.keyboard.press("w");
    await page.waitForSelector(".wizard");
    await page.waitForSelector(".leader-layer", { state: "detached" });
  });
}, 30_000);

test("the column's keys share one rail, and each list wears its box", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await open(page);
    await waitForIdeas(page, 1);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await capAt(page, "O");

    const boxes = await page.evaluate(() => {
      const lists = [...document.querySelectorAll<HTMLElement>(".sidebar .list-group")].map((list) => {
        const box = list.getBoundingClientRect();
        return {
          left: Math.round(box.left),
          right: Math.round(box.right),
          top: Math.round(box.top),
          bottom: Math.round(box.bottom),
        };
      });
      const sidebar = document.querySelector(".sidebar")!.getBoundingClientRect();
      return { lists, sidebarRight: Math.round(sidebar.right), viewport: window.innerHeight };
    });
    // The lane is the column's content edge: its own 10px of padding inside the drag handle.
    const rail = boxes.sidebarRight - 10 - 9;

    // The column reads as one rail: every cap on it, however far its control reaches.
    const drawn = await layer(page);
    for (const label of ["Q", "W", "E", "R", "T", "Y", "U", "I", "O"]) {
      const cap = drawn.keys.find((key) => key.label === label);
      expect({ label, x: cap?.x }).toEqual({ label, x: rail });
    }

    // Each group's cap is at the middle of the part of its list that is on screen, and its box is
    // drawn before anything is numbered.
    expect(drawn.outlines.length).toBe(boxes.lists.length);
    boxes.lists.forEach((list, index) => {
      const middle = (Math.max(list.top, 0) + Math.min(list.bottom, boxes.viewport)) / 2;
      const cap = drawn.keys.find((key) => key.label === ["E", "R"][index]);
      expect(cap).toBeDefined();
      // The cap is centred on that middle: its own top is half a cap above it.
      expect(Math.abs((cap?.y ?? 0) + 9 - middle)).toBeLessThanOrEqual(1);
      const outline = drawn.outlines[index];
      expect(outline?.resting).toBe(true);
      expect(outline?.x).toBe(list.left - 4);
      expect(outline?.width).toBe(list.right - list.left + 8);
    });

    // Numbering a group keeps the same box and makes it the numbered one: what changes is what is
    // inside it. (The changes' group, since a group with one item goes there instead.)
    await page.keyboard.press("r");
    await page.waitForSelector(".leader-key.number");
    const numbered = await layer(page);
    expect(numbered.outlines.length).toBe(1);
    expect(numbered.outlines[0]?.resting).toBe(false);
    expect({ x: numbered.outlines[0]?.x, width: numbered.outlines[0]?.width }).toEqual({
      x: drawn.outlines[1]?.x,
      width: drawn.outlines[1]?.width,
    });
  });
}, 30_000);

test("the wizard's controls are the view's row, and a disabled control takes no key", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await page.goto(`${url}/new`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".wizard");

    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // Discard, the plan, then the sections' Edit… buttons: the column's keys are there too, and
    // S/D/F belong to the view alone. A (Create idea) is disabled until the id is set, so it has
    // no key of its own — the slot is still A, and pressing it does nothing. The badges are a
    // render away from the controls, so wait for the set rather than reading it once.
    await page.waitForFunction(() => {
      const shown = [...document.querySelectorAll(".leader-key")].map((badge) => badge.textContent);
      return ["S", "D", "F"].every((key) => shown.includes(key)) && !shown.includes("A");
    });
    await page.keyboard.press("a");
    expect(await page.locator(".leader-layer").count()).toBe(1);
    expect(await page.locator(".wizard").count()).toBe(1);

    // S is Discard: the draft goes and the mode with it.
    await page.keyboard.press("s");
    await page.waitForSelector(".wizard", { state: "detached" });
    await page.waitForSelector(".leader-layer", { state: "detached" });
  });
}, 30_000);

test("a menu opened by its key is numbered, and Escape unwinds one layer at a time", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await open(page);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");

    // T opens the workspace switcher, which the mode then numbers.
    await page.keyboard.press("t");
    await page.waitForSelector(".sidebar .workspace-row .menu-items");
    await page.waitForSelector(".leader-key.number");
    // The current workspace is a disabled row: number only what a digit can press.
    expect(await page.locator(".leader-key.number").count()).toBe(
      await page.locator(".sidebar .workspace-row .menu-items button:not(:disabled)").count(),
    );
    expect(await page.locator(".leader-key.number").count()).toBeGreaterThan(0);

    // A press on a menu item runs it: the mode's teardown must not take the row out from under
    // the click. The row it picks is the one the switcher then shows.
    const item = page.locator(".sidebar .workspace-row .menu-items button:not(:disabled)").first();
    const picked = (await item.innerText()).trim();
    await item.click();
    await page.waitForSelector(".sidebar .workspace-row .menu-items", { state: "detached" });
    await page.waitForSelector(".leader-layer", { state: "detached" });
    await page.waitForFunction(
      (wanted) =>
        document.querySelector(".sidebar .workspace-row button.workspace")?.textContent?.includes(wanted),
      picked,
      { timeout: 8000 },
    );

    // The keyboard path, opened again: the first Escape closes the menu and the mode stays.
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("t");
    await page.waitForSelector(".sidebar .workspace-row .menu-items");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".sidebar .workspace-row .menu-items", { state: "detached" });
    await page.waitForSelector(".leader-key.number", { state: "detached" });
    expect(await page.locator(".leader-layer").count()).toBe(1);

    // A held Escape is one press: its repeat must not reach the mode's exit.
    await page.evaluate(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(await page.locator(".leader-layer").count()).toBe(1);

    // The second is the mode's.
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });
  });
}, 30_000);

test("a group with one item goes there, and the keys stay up for the next one", async () => {
  if (!usable) return;
  // One idea: E has a single item, so it goes to it instead of numbering the group.
  await withPage(async (page) => {
    await open(page);
    await waitForIdeas(page, 1);
    // This is the one-idea case by construction: LEADER-1 is the only idea before this point.
    expect(await page.locator('[data-leader-item="ideas"]').count()).toBe(1);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // The cap is on the list, not on the heading over it: one item is still a group.
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".leader-key")].some((badge) => badge.textContent === "E"),
    );

    // An idea is a place to go: it opens, and the keys stay up for the view or terminal next, with
    // the view's own keys over the page that arrived.
    await page.keyboard.press("e");
    await page.waitForSelector(".change-chrome");
    expect(await page.locator(".leader-layer").count()).toBe(1);
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".leader-key")].some((badge) => badge.textContent === "A"),
    );

    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });
  });
}, 30_000);

test("a numbered group is picked by a digit, or walked with the arrows", async () => {
  if (!usable) return;
  // This test's own second idea: E numbers two items, whatever the other tests left behind.
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "EXTRA-1", title: "Another idea", state: "Ideation" }),
  });
  expect(created.status).toBe(201);

  await withPage(async (page) => {
    await open(page);
    await waitForIdeas(page, 2);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("e");
    await page.waitForSelector(".leader-key.number");
    // The numbers are the only keys then: a letter cap would be a key that does nothing.
    expect(await page.locator(".leader-key:not(.number)").count()).toBe(0);
    const ideas = await page.locator('[data-leader-item="ideas"]').count();
    expect(await page.locator(".leader-key.number").count()).toBe(Math.min(ideas, 10));

    // Escape backs out of the numbering and leaves the mode on; a second leaves the mode.
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-key.number", { state: "detached" });
    expect(await page.locator(".leader-layer").count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });

    // The digit picks that item; the idea opens and the keys stay up for the view next.
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("e");
    await page.waitForSelector(".leader-key.number");
    await page.keyboard.press("1");
    await page.waitForSelector(".change-chrome");
    await page.waitForSelector(".leader-key.number", { state: "detached" });
    expect(await page.locator(".leader-layer").count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });

    // The arrows move the highlight and Enter takes it — and, being a pick, leaves the mode on.
    await open(page);
    await waitForIdeas(page, 2);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("e");
    await page.waitForSelector(".leader-key.number");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".change-chrome");
    expect(await page.locator(".leader-layer").count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });
  });
}, 30_000);

test("R numbers the active changes, and a digit picks one", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await open(page);
    await page.waitForFunction(
      () => document.querySelectorAll('[data-leader-item="changes"]').length >= 2,
      null,
      { timeout: 15_000 },
    );
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("r");
    await page.waitForSelector(".leader-key.number");
    const changes = await page.locator('[data-leader-item="changes"]').count();
    expect(await page.locator(".leader-key.number").count()).toBe(Math.min(changes, 10));
    await page.keyboard.press("2");
    await page.waitForSelector(".change-chrome");
    // A change is somewhere to go: the keys stay up for its views and terminals.
    await page.waitForSelector(".leader-key.number", { state: "detached" });
    expect(await page.locator(".leader-layer").count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });
  });
}, 30_000);

/** A running workflow, for the change whose title row has the workflow's menu. */
const runningWorkflow: ChangeWorkflow = {
  label: "Feature",
  instructions: "",
  start: "plan",
  steps: [
    { id: "plan", label: "Plan", kind: "agent", halt: false, instructions: "", position: { x: 0, y: 0 } },
  ],
  edges: [{ from: "plan" }],
  questions: "corvi",
  current: "plan",
  status: "running",
  active: true,
  history: [{ event: "start", step: "plan", by: "user", at: "2026-12-06T10:00:00.000Z" }],
};

/** The changes, with KEYS-1 following that workflow. */
const withWorkflow: FakeHandler = (request) =>
  request.method === "GET" && request.path === "/api/changes/KEYS-1/workflow"
    ? ({ workflow: runningWorkflow, text: "", revision: "r1" } satisfies ChangeWorkflowResponseDto)
    : changes.handle(request);

const shownKeys = (page: Page): Promise<(string | null)[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll(".leader-key:not(.number)")].map((badge) => badge.textContent),
  );

test("a change's own row is keyed, and its menus are numbered", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await page.goto(`${url}/changes/STARTED-1`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".change-bar");
    // The row's menus are the change's: they arrive with the record, not with the chrome.
    await page.waitForSelector(".change-bar button.actions");

    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // The badges are computed at render from the controls; wait for the set rather than reading
    // once, which can land on the commit that is still adding them.
    // A numbers the views, S is "+", which is always there; D is the window list, and this change
    // has no windows to pick from, so that entry takes no key. F is the workflow's menu, and this
    // change follows none. G and H are the state and actions menus, in their places all the same.
    await page.waitForFunction(
      () => {
        const shown = [...document.querySelectorAll(".leader-key")].map((badge) => badge.textContent);
        return ["A", "S", "G", "H"].every((key) => shown.includes(key));
      },
      null,
      { timeout: 5000 },
    );
    const shown = await shownKeys(page);
    expect(shown).not.toContain("D");
    expect(shown).not.toContain("F");

    // H opens the actions menu, which is numbered; the mode stays.
    await page.keyboard.press("h");
    await page.waitForSelector(".change-bar [data-leader-menu]");
    await page.waitForSelector(".leader-key.number");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".change-bar [data-leader-menu]", { state: "detached" });
    expect(await page.locator(".leader-layer").count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });

    // G opens the state menu, which is numbered like any other list; the current state is
    // disabled, so only the states that can be moved to are numbered.
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("g");
    await page.waitForSelector(".change-bar [data-leader-menu]");
    await page.waitForSelector(".leader-key.number");
    expect(await page.locator(".leader-key.number").count()).toBe(
      await page.locator(".change-bar [data-leader-menu] button:not(:disabled)").count(),
    );
    await page.keyboard.press("Escape");
    await page.waitForSelector(".change-bar [data-leader-menu]", { state: "detached" });
    expect(await page.locator(".leader-layer").count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });

    // A numbers the views in the strip's order — Plan, Workflow, Dashboard, then the extension's
    // Changes — and 3 is Dashboard: the strip goes where its number says, and the mode ends there.
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // A sits in the strip's top leading corner — the union of its buttons.
    const tabBoxes = (): Promise<{ left: number; top: number }[]> =>
      page.locator(".tool-strip .tool-tab").evaluateAll((tabs) =>
        tabs.map((tab) => {
          const box = tab.getBoundingClientRect();
          return { left: Math.round(box.left), top: Math.round(box.top) };
        }),
      );
    const viewsKey = await capAt(page, "A");
    const views = await tabBoxes();
    expect(Math.abs(viewsKey.x - 2 - views[0]!.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(viewsKey.y - 2 - views[0]!.top)).toBeLessThanOrEqual(1);

    await page.keyboard.press("a");
    await page.waitForFunction(() => document.querySelectorAll(".leader-key.number").length === 4, null, {
      timeout: 5000,
    });
    // Each view's number sits in its button's top leading corner; and the caps are drawn after
    // the boxes, so the outline and the highlight that cross them are under them.
    const numbered = (await layer(page)).keys.filter((key) => /^[0-9]$/.test(key.label));
    views.forEach((tab, index) => {
      const cap = numbered.find((key) => key.label === String(index + 1));
      if (cap === undefined) throw new Error(`no ${String(index + 1)} cap`);
      expect(Math.abs(cap.x - 2 - tab.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(cap.y - 2 - tab.top)).toBeLessThanOrEqual(1);
    });
    expect(
      await page.evaluate(() => {
        const drawn = [...document.querySelectorAll(".leader-layer > *")];
        const lastBox = drawn.findLastIndex((part) => !part.classList.contains("leader-key"));
        const firstCap = drawn.findIndex((part) => part.classList.contains("leader-key"));
        return lastBox < firstCap;
      }),
    ).toBe(true);
    await page.keyboard.press("3");
    await page.waitForSelector(".change-panel .widgets-fieldset");
    expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("aria-label")).toBe("Dashboard");
    await page.waitForSelector(".leader-layer", { state: "detached" });
  });
}, 30_000);

test("the views run down the page's right edge, out of the windows' row", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await page.goto(`${url}/changes/STARTED-1`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".tool-strip .tool-tab");
    const views = page.locator(".tool-strip .tool-tab");
    await page.waitForFunction(() => document.querySelectorAll(".tool-strip .tool-tab").length === 4);
    expect(await views.evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("aria-label")))).toEqual([
      "Plan",
      "Workflow",
      "Dashboard",
      "Changes",
    ]);
    // The strip is the page's right edge, one button under the next; the windows' row has none.
    const edge = await page.evaluate(() => {
      const strip = document.querySelector(".tool-strip")!.getBoundingClientRect();
      const [first, second] = [...document.querySelectorAll(".tool-strip .tool-tab")].map((tab) =>
        tab.getBoundingClientRect(),
      );
      return {
        right: Math.round(strip.right),
        width: window.innerWidth,
        stacked: second!.top >= first!.bottom,
      };
    });
    expect(edge.right).toBe(edge.width);
    expect(edge.stacked).toBe(true);
    expect(await page.locator(".change-tabs .tool-tab, .change-tabs .views").count()).toBe(0);
    await page.getByRole("button", { name: "Dashboard", exact: true }).click();
    await page.waitForSelector(".change-panel .widgets-fieldset");
  });
}, 30_000);

test("F opens the workflow's menu when the change follows one", async () => {
  if (!usable) return;
  const page = await openPage("/", { handle: withWorkflow });
  await page.goto(`${url}/changes/KEYS-1`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".change-bar .workflow-step");
  await page.waitForSelector(".change-bar button.actions");

  await page.keyboard.press("Control+Space");
  await page.waitForSelector(".leader-layer");
  await page.waitForFunction(
    () => {
      const shown = [...document.querySelectorAll(".leader-key")].map((badge) => badge.textContent);
      return ["A", "S", "F", "G", "H"].every((key) => shown.includes(key));
    },
    null,
    { timeout: 5000 },
  );
  await page.keyboard.press("f");
  await page.waitForSelector(".change-bar [data-leader-menu]");
  await page.waitForSelector(".leader-key.number");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".change-bar [data-leader-menu]", { state: "detached" });
  // The menu was the next layer of the mode, as the state's and the actions' are: Escape puts the
  // menu away and leaves the keys up.
  expect(await page.locator(".leader-layer").count()).toBe(1);
  await page.keyboard.press("Escape");
  await page.waitForSelector(".leader-layer", { state: "detached" });
}, 30_000);

test("a dialog that opens under the mode takes the keyboard", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    // A guarded page with somewhere to go back to: an unsaved settings edit makes Back ask, and
    // the question is a modal.
    await open(page);
    // The bottom row's first control is Settings (the gear's own SVG also names it, so match the
    // button element rather than the name).
    await page.locator(".sidebar .bottom-row button").first().click();
    await page.waitForSelector("nav.tabs");
    await page.getByLabel("Repositories directory").fill("/tmp/a-repositories-draft");
    // The guard holds Back only once the page counts the draft as unsaved, which is also when its
    // Save button turns on: pressed before that, `[` simply goes back and no question comes.
    await page.locator(".page button.create:enabled", { hasText: "Save" }).waitFor();
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // `[` is Back while the mode is on; the guard holds it and opens its dialog.
    await page.keyboard.press("[");
    const prompt = page.locator("dialog", { hasText: "Unsaved settings" });
    await prompt.waitFor();
    // The dialog owns the keyboard from the moment it is there: the keys go with it.
    await page.waitForSelector(".leader-layer", { state: "detached" });
    // And Escape is the dialog's (Stay), not a mode key.
    await page.keyboard.press("Escape");
    await prompt.waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe("/settings");
  });
}, 30_000);

test("the chord does not press a dialog's focused button", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await page.goto(`${url}/changes/LEADER-1`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".change-bar");
    // The cheat sheet is a modal dialog whose first focusable control is Close; Space is a
    // button's activation key, so the chord must be taken rather than left to it.
    await page.locator(".change-bar button", { hasText: "Actions" }).click();
    await page.getByRole("button", { name: "terminal cheat sheet" }).click();
    await page.waitForSelector("dialog[open]");
    await page.locator("dialog[open] button", { hasText: "Close" }).focus();

    await page.keyboard.press("Control+Space");
    expect(await page.locator("dialog[open]").count()).toBe(1);
    expect(await page.locator(".leader-layer").count()).toBe(0);
  });
}, 30_000);

test("Ctrl+Enter creates the idea, and a dialog's own Ctrl+Enter is the dialog's", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await page.goto(`${url}/new`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".wizard-body");
    await page.getByLabel("Change id").fill("KEYS-7");

    // The repositories browser is a modal dialog: the leader does not open over it, its Ctrl+Enter
    // closes it, and the page under it is not created. Closing it puts the keyboard back on the
    // "Edit…" that opened it.
    const edit = page.locator(".wizard-sections .repos-field").getByRole("button", { name: "Edit…" });
    await edit.click();
    await page.waitForSelector("dialog[open]");
    await page.keyboard.press("Control+Space");
    expect(await page.locator(".leader-layer").count()).toBe(0);
    await page.keyboard.press("Control+Enter");
    await page.waitForSelector("dialog[open]", { state: "detached" });
    expect(await page.locator(".wizard").count()).toBe(1);
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent)).toContain(
      "Edit",
    );

    // Outside the dialog the same key is the wizard's — with the keycaps up too, since the hint
    // on Create idea advertises it there. An open menu is the mode's and goes with it.
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("t");
    await page.waitForSelector(".sidebar .workspace-row [data-leader-menu]");
    await page.keyboard.press("Control+Enter");
    await page.waitForSelector(".change-chrome");
    await page.waitForSelector(".leader-layer", { state: "detached" });
    await page.waitForSelector(".sidebar .workspace-row [data-leader-menu]", { state: "detached" });
    expect(new URL(page.url()).pathname).toBe("/changes/KEYS-7");
  });
}, 30_000);

test("Ctrl+Enter in the plan editor is the wizard's, not the editor's", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await page.goto(`${url}/new`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".wizard-body");
    // CodeMirror binds Mod-Enter to insertBlankLine: the wizard takes the key ahead of it, so the
    // plan is not edited and nothing is created while the id is still empty.
    await page.locator(".cm-content").click();
    const lines = await page.locator(".cm-line").count();
    await page.keyboard.press("Control+Enter");
    // Taken at the document capture, before CodeMirror's handler would run: the count cannot have
    // moved, and waiting for a pause would only hide a leak that had.
    expect(await page.locator(".cm-line").count()).toBe(lines);
    expect(await page.locator(".wizard").count()).toBe(1);

    await page.getByLabel("Change id").fill("EDITOR-9");
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+Enter");
    await page.waitForSelector(".change-chrome");
    expect(new URL(page.url()).pathname).toBe("/changes/EDITOR-9");
  });
}, 30_000);

test("on a narrow window the keys open the column, and the toggle closes both", async () => {
  if (!usable) return;
  await withPage(
    async (page) => {
      // Narrow enough for the drawer: the column is off-screen and out of the tab order, so its
      // keys would be nowhere. It is in the DOM, but not visible, which is the point.
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".sidebar .list", { state: "attached" });
      expect(await page.locator(".sidebar.open").count()).toBe(0);

      await page.keyboard.press("Control+Space");
      await page.waitForSelector(".leader-layer");
      await page.waitForSelector(".sidebar.open");

      // A control in the auto-opened drawer takes the press: the mode ends on mousedown, the
      // drawer closes after the click, and the navigation still happens.
      await page.locator(".sidebar .bottom-row button").first().click();
      await page.waitForFunction(() => location.pathname === "/settings");
      await page.waitForSelector(".sidebar.open", { state: "detached" });

      // Back to the overview for the keyboard paths.
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".sidebar .list", { state: "attached" });
      await page.keyboard.press("Control+Space");
      await page.waitForSelector(".leader-layer");
      await page.waitForSelector(".sidebar.open");

      // A menu under the drawer is the mode's layer, not the drawer's: Escape closes the menu and
      // leaves the drawer and the mode up.
      await page.keyboard.press("t");
      await page.waitForSelector(".sidebar [data-leader-menu]");
      await page.waitForSelector(".leader-key.number");
      await page.keyboard.press("Escape");
      await page.waitForSelector(".sidebar [data-leader-menu]", { state: "detached" });
      expect(await page.locator(".sidebar.open").count()).toBe(1);
      expect(await page.locator(".leader-layer").count()).toBe(1);

      // The toggle owns its press: the click ends the mode and closes the drawer it opened.
      await page.locator(".drawer-toggle").click();
      await page.waitForSelector(".leader-layer", { state: "detached" });
      await page.waitForSelector(".sidebar.open", { state: "detached" });

      // Escape does the same when the mode is opened again.
      await page.keyboard.press("Control+Space");
      await page.waitForSelector(".leader-layer");
      await page.waitForSelector(".sidebar.open");
      await page.keyboard.press("Escape");
      await page.waitForSelector(".leader-layer", { state: "detached" });
      await page.waitForSelector(".sidebar.open", { state: "detached" });
    },
    { width: 600, height: 800 },
  );
}, 30_000);

test("a press while the mode is off does not keep the drawer open later", async () => {
  if (!usable) return;
  await withPage(
    async (page) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".sidebar .list", { state: "attached" });
      // Two ordinary presses with the mode off, and no goto in between: the flag they touch must
      // not outlive them.
      await page.locator(".drawer-toggle").click();
      await page.locator(".drawer-toggle").click();
      await page.keyboard.press("Control+Space");
      await page.waitForSelector(".sidebar.open");
      await page.keyboard.press("Escape");
      await page.waitForSelector(".leader-layer", { state: "detached" });
      await page.waitForSelector(".sidebar.open", { state: "detached" });
    },
    { width: 600, height: 800 },
  );
}, 30_000);

test("a window narrowing under the mode gives it the drawer", async () => {
  if (!usable) return;
  await withPage(async (page) => {
    await open(page);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    expect(await page.locator(".sidebar.open").count()).toBe(0);

    await page.setViewportSize({ width: 600, height: 800 });
    await page.waitForSelector(".sidebar.open");

    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });
    await page.waitForSelector(".sidebar.open", { state: "detached" });
  });
}, 30_000);

test("a list taller than the window keeps its key at the middle of what is on screen", async () => {
  if (!usable) return;
  // Enough ideas that the column scrolls in a short window: the whole list's middle is below the
  // fold, and a cap there would be a key nobody can see.
  for (let index = 0; index < 30; index += 1) {
    const created = await fetch(`${url}/api/changes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: `MANY-${index}`, title: `An idea, number ${index}`, state: "Ideation" }),
    });
    expect(created.status).toBe(201);
  }

  await withPage(
    async (page) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".sidebar .list");
      await page.waitForFunction(
        () => document.querySelectorAll('[data-leader-item="ideas"]').length >= 30,
        null,
        { timeout: 20_000 },
      );
      await page.keyboard.press("Control+Space");
      await page.waitForSelector(".leader-layer");
      const cap = await capAt(page, "E");
      const list = await page.evaluate(() => {
        const box = document.querySelector<HTMLElement>(".sidebar .list-group")!.getBoundingClientRect();
        return { top: Math.round(box.top), bottom: Math.round(box.bottom), viewport: window.innerHeight };
      });
      // Taller than the window: the middle of the whole list would be off the bottom.
      expect(list.bottom).toBeGreaterThan(list.viewport);
      const middle = (Math.max(list.top, 0) + Math.min(list.bottom, list.viewport)) / 2;
      expect(Math.abs(cap.y + 9 - middle)).toBeLessThanOrEqual(1);
      expect(cap.y).toBeGreaterThanOrEqual(0);
      expect(cap.y).toBeLessThanOrEqual(list.viewport - 18);
    },
    { width: 1280, height: 520 },
  );
}, 40_000);
