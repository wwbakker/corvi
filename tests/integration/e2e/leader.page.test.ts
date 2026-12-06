import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, type Page } from "playwright";
import {
  budget,
  closePages,
  gitRepo,
  openBrowser,
  openFirstWindow,
  startTestServer,
  stopTestServer,
  testTempDir,
  waitFor,
  withPage,
} from "../helpers.ts";

/**
 * Leader mode through the page: `Ctrl+Space` lays the column's keys over the controls, the next
 * key goes where its badge says, an unmapped or disabled key does nothing, and an open menu is
 * numbered and unwound one layer at a time. The key assignment itself is pinned in
 * leader.test.ts; this is the way through the mode, which is where the elements, the dialogs and
 * the focus live.
 *
 * Here: the mode inside a real terminal, and over the terminal windows' tabs and dialogs. The rest
 * of the mode is the UI's page test (`packages/ui-corvi/test/leader.page.test.ts`).
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("leader-page");
  ({ server, url } = await startTestServer(tmp));

  // A started change for the row that has a state menu (an idea shows a chip instead), with a
  // real checkout so the server accepts it.
  const repos = join(tmp, "repos");
  await mkdir(repos, { recursive: true });
  const checkout = await gitRepo(repos, "alpha");
  for (const id of ["STARTED-1", "STARTED-2", "SELECT-1", "KEYS-1"]) {
    const started = await fetch(`${url}/api/changes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id,
        title: `A started change (${id})`,
        state: "Implementation",
        checkouts: [{ path: checkout, location: "original", branch: { kind: "current" } }],
      }),
    });
    expect(started.status).toBe(201);
  }
  const idea = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "LEADER-1", title: "An idea", state: "Ideation" }),
  });
  expect(idea.status).toBe(201);
});

afterAll(async () => {
  if (!usable) return;
  await closePages(browser, "leader-page");
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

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

/** What the focused element is, by class: `<body>` has none and is the thing a lost keyboard
 * looks like. */
const focused = (page: Page): Promise<string> =>
  page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName || "");

/** One window opened in a directory of the test's choosing, answering the change's windows as the
 * server presents them — `where` included, which is what the dialog shows. */
const openWindowAt = async (
  changeId: string,
  directory: string,
): Promise<{ readonly id: string; readonly where?: string }[]> => {
  const response = await fetch(`${url}/api/changes/${changeId}/terminal/windows`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "new", directory }),
  });
  expect(response.ok).toBe(true);
  return (await response.json()) as { readonly id: string; readonly where?: string }[];
};

/** The window list's leader key, and the dialog it opens. */
const openSelectDialog = async (page: Page): Promise<void> => {
  await page.keyboard.press("Control+Space");
  await page.waitForSelector(".leader-layer");
  await page.keyboard.press("h");
  await page.waitForSelector(".select-terminal-dialog[open]");
};

/** The dialog's rows as drawn: the window each one names, its name and place, its number, and
 * whether it is the window on screen. */
type DialogRow = {
  readonly id: string;
  readonly label: string;
  readonly where: string;
  readonly icon: number;
  readonly current: boolean;
  readonly number: string;
};

const dialogRows = (page: Page): Promise<DialogRow[]> =>
  page.locator(".select-terminal-dialog .terminal-row").evaluateAll((elements) =>
    elements.map((element) => ({
      id: element.getAttribute("data-window-id") ?? "",
      label: element.querySelector(".label")?.textContent?.trim() ?? "",
      where: element.querySelector(".where")?.textContent?.trim() ?? "",
      icon: element.querySelectorAll(".ic svg").length,
      current: element.getAttribute("aria-current") === "true",
      number: element.querySelector("kbd")?.textContent?.trim() ?? "",
    })),
  );

/** The window the dialog's cursor is on, by id. */
const highlightedRow = (page: Page): Promise<string | null> =>
  page.evaluate(
    () =>
      document
        .querySelector(".select-terminal-dialog .terminal-row.current")
        ?.getAttribute("data-window-id") ?? null,
  );

/** Wait until the tab of this window is the one on screen: the switch is the session's, so it
 * lands a round trip after the pick. */
const waitForCurrentTab = (page: Page, windowId: string): Promise<unknown> =>
  page.waitForFunction(
    (wanted) =>
      document.querySelector(`.window-tab[data-window-id="${wanted}"]`)?.classList.contains("current") ===
      true,
    windowId,
  );

/** The terminal's line under the cursor, read from xterm's own buffer. */ type TerminalHost = {
  corviTerminal?: {
    buffer: {
      active: {
        length: number;
        baseY: number;
        cursorY: number;
        getLine(y: number): { translateToString(trim: boolean): string } | undefined;
      };
    };
  };
};

const cursorLine = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const screen = document.querySelector(".terminal-screen") as unknown as TerminalHost | null;
    const buffer = screen?.corviTerminal?.buffer.active;
    if (buffer === undefined) return "";
    const line = buffer.getLine(buffer.baseY + buffer.cursorY);
    return line?.translateToString(true) ?? "";
  });

test("the chord works from inside the terminal, keeps keys out of it, and gives it back", async () => {
  if (!usable) return;
  await withPage(browser, async (page) => {
    await page.goto(`${url}/changes/LEADER-1/terminals`, { waitUntil: "domcontentloaded" });
    // A window is opened, not implied: arriving at the terminal view starts nothing.
    await openFirstWindow(page);
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 20_000 });
    await page.locator(".terminal-screen").click();
    expect(await focused(page)).toContain("xterm-helper-textarea");

    // The prompt is drawn a moment after the pty starts. Wait for the same line twice: a prompt
    // that is still being drawn would be a baseline the next line is compared against wrongly.
    await page.waitForFunction(
      () => {
        const screen = document.querySelector(".terminal-screen") as unknown as TerminalHost | null;
        const buffer = screen?.corviTerminal?.buffer.active;
        if (buffer === undefined) return false;
        const text = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true) ?? "";
        const seen = window as unknown as { stablePrompt?: string };
        if (text.trim() === "") {
          seen.stablePrompt = undefined;
          return false;
        }
        if (seen.stablePrompt === text) return true;
        seen.stablePrompt = text;
        return false;
      },
      null,
      { timeout: 20_000, polling: 100 },
    );
    const line = await cursorLine(page);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // The chord is taken at the document, so the shell never saw it (NUL) and the mode is on.
    expect(await focused(page)).toContain("xterm-helper-textarea");

    // An unmapped key does nothing at all: it is not typed into the shell. A short grace is the
    // only gate a negative assertion has; nothing in the page reports "a key did not arrive".
    await page.keyboard.press("1");
    await page.waitForTimeout(200);
    expect(await cursorLine(page)).toBe(line);

    // A held chord repeats: every repeat is taken before xterm's handler sees it.
    await page.evaluate(() => {
      const counts = window as unknown as { xtermKeys: number };
      counts.xtermKeys = 0;
      document.querySelector(".xterm-helper-textarea")?.addEventListener(
        "keydown",
        () => {
          counts.xtermKeys += 1;
        },
        true,
      );
    });
    await page.evaluate(() => {
      const target = document.activeElement ?? document.body;
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Space",
          key: " ",
          ctrlKey: true,
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(await page.evaluate(() => (window as unknown as { xtermKeys: number }).xtermKeys)).toBe(0);
    expect(await page.locator(".leader-layer").count()).toBe(1);
    expect(await cursorLine(page)).toBe(line);

    // Escape leaves the mode and the keyboard is still the terminal's. The key stays *down* for
    // the repeat check below: its auto-repeat belongs to this press, not to the shell.
    await page.keyboard.down("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });
    expect(await focused(page)).toContain("xterm-helper-textarea");

    // Without the tail guard the repeat below reaches xterm and sends an escape.
    await page.evaluate(() => {
      const counts = window as unknown as { xtermKeys: number };
      counts.xtermKeys = 0;
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(await page.evaluate(() => (window as unknown as { xtermKeys: number }).xtermKeys)).toBe(0);
    await page.keyboard.up("Escape");

    // A press on empty shell chrome hands the keyboard back to the terminal, not to the body.
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    const band = await page.locator(".sidebar > .band").boundingBox();
    if (!band) throw new Error("the brand row did not lay out");
    await page.mouse.click(band.x + 120, band.y + band.height / 2);
    await page.waitForSelector(".leader-layer", { state: "detached" });
    expect(await focused(page)).toContain("xterm-helper-textarea");

    // No page owns Ctrl+Enter here: it is an unmapped key, taken, and the mode stays — it must not
    // reach TerminalPane, which would encode it into the pty.
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("Control+Enter");
    expect(await page.locator(".leader-layer").count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".leader-layer", { state: "detached" });

    // A press into the terminal is a press on the biggest control there is: xterm focuses its own
    // textarea, and the mode must not hand the keyboard back to the button it started from.
    const gear = page.locator(".sidebar .bottom-row button").first();
    await gear.focus();
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.locator(".terminal-screen").click();
    await page.waitForSelector(".leader-layer", { state: "detached" });
    expect(await focused(page)).toContain("xterm-helper-textarea");

    // G is "+": it opens another window's dialog, with its keys showing, and the mode ends with
    // the navigation. The first window has to be in the client's list: a change with no window has
    // nothing to add one to.
    await page.waitForSelector('[data-window-index="0"]', { timeout: 10_000 });
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("g");
    await page.waitForSelector(".new-terminal-dialog[open]");
    expect(await page.locator(".new-terminal-dialog .choice kbd").count()).toBe(2);
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await page.waitForSelector('[data-window-index="1"]');
    await page.waitForSelector(".leader-layer", { state: "detached" });
    // A window you open leads the row, so the window that was there is the row's second position.
    await page.waitForFunction(() => document.querySelector(".change-tabs [data-window-index='1']") !== null);

    // H opens the window list; a digit picks a row and the page switches to that window.
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("h");
    await page.waitForSelector(".select-terminal-dialog[open]");
    await page.waitForSelector(".leader-layer", { state: "detached" });
    expect(await page.locator(".select-terminal-dialog .terminal-row").count()).toBe(2);
    // The row's own window, by id: the list reorders as windows come and go, so the position is
    // only what the number beside the row means, not an identity.
    const picked = await page.evaluate(() =>
      document.querySelectorAll(".select-terminal-dialog .terminal-row")[1]?.getAttribute("data-window-id"),
    );
    expect(picked).toBeTruthy();
    await page.keyboard.press("2");
    await page.waitForSelector(".select-terminal-dialog[open]", { state: "detached" });
    // The switch is the session's: wait for the tab to say it is the one on screen.
    await page.waitForFunction(
      (id) => document.querySelector(`.window-tab[data-window-id="${id}"]`)?.classList.contains("current"),
      picked,
    );
  });
}, 45_000);

test("the window tabs are one control, with the list's key over the strip", async () => {
  if (!usable) return;
  await withPage(browser, async (page) => {
    await page.goto(`${url}/changes/STARTED-2/terminals`, { waitUntil: "domcontentloaded" });
    // A first window, opened from the +: the view itself starts nothing.
    await openFirstWindow(page);
    // A second window, so the strip is more than one tab.
    await page.locator(".change-tabs button.window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await page.waitForSelector('.change-tabs [data-window-index="1"]', { timeout: 20_000 });

    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // The list's key is H, now that "+" has G; the strip is no longer numbered in place, so no tab
    // carries a key and no box is drawn around them.
    const drawn = await layer(page);
    // No box around the tabs: they are not a group to number any more, so nothing is outlined
    // over them (the column's own lists are, elsewhere on the page).
    const tabsSpan = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll<HTMLElement>(".change-tabs [data-window-index]")].map(
        (tab) => tab.getBoundingClientRect(),
      );
      return {
        left: Math.round(Math.min(...boxes.map((box) => box.left))),
        right: Math.round(Math.max(...boxes.map((box) => box.right))),
      };
    });
    expect(
      drawn.outlines.filter(
        (outline) => outline.x + outline.width > tabsSpan.left && outline.x < tabsSpan.right,
      ).length,
    ).toBe(0);

    // The strip is `display: contents`, so the key sits on the row's last window — at its trailing
    // corner, over the windows as a group rather than on any one of them. (The layer's coordinates
    // are fractional; the boxes read here are rounded.)
    //
    // A window's title arrives from its shell, so the strip keeps widening after the key is drawn
    // and the layer re-renders when it does: reading the key and the tab once caught the pair
    // between two renders, which is how the last tab's trailing edge came to be 82px off. Wait for
    // the two to agree, then assert.
    const trailingCorner = async (): Promise<{
      readonly cap: Layer["keys"][number];
      readonly last: { readonly right: number; readonly top: number };
    }> => ({
      cap: await capAt(page, "H"),
      last: await page.evaluate(() => {
        const tabs = [...document.querySelectorAll<HTMLElement>(".change-tabs [data-window-index]")];
        const box = tabs.at(-1)!.getBoundingClientRect();
        return { right: Math.round(box.right), top: Math.round(box.top) };
      }),
    });
    const onCorner = ({ cap, last }: Awaited<ReturnType<typeof trailingCorner>>): boolean =>
      Math.abs(cap.x + 9 - last.right) <= 1 && Math.abs(cap.y + 9 - last.top) <= 1;
    await waitFor(
      "the key to sit on the strip's trailing corner",
      async () => onCorner(await trailingCorner()),
      budget(8_000),
    );
    const { cap, last } = await trailingCorner();
    expect(Math.abs(cap.x + 9 - last.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(cap.y + 9 - last.top)).toBeLessThanOrEqual(1);

    // "+" comes first in the group: the control that opens a window sits before the windows it
    // adds to, and a window opened from it arrives at that end of the row too.
    const order = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".change-tabs .window-tabs > button.window-tab")].map(
        (tab) => (tab.classList.contains("new") ? "new" : `w${tab.dataset.windowIndex}`),
      ),
    );
    expect(order).toEqual(["new", "w0", "w1"]);

    // A window is where you type: the key leaves the mode with the navigation, and the dialog it
    // opened is the page's until it closes.
    await page.keyboard.press("h");
    await page.waitForSelector(".select-terminal-dialog[open]");
    await page.waitForSelector(".leader-layer", { state: "detached" });
  });
}, 40_000);

test("the select-terminal dialog lists each window's place, read left to right", async () => {
  if (!usable) return;
  await withPage(browser, async (page) => {
    // Four shapes of place: the change root, a change-relative path led by a digit, one led by a
    // letter, and the absolute path a pane outside the change gets. The places come from the
    // server, in the form it presents them in.
    const changeDir = join(tmp, "changes", "SELECT-1");
    await mkdir(join(changeDir, "2024", "notes"), { recursive: true });
    await mkdir(join(changeDir, "src", "2024", "docs"), { recursive: true });
    await page.goto(`${url}/changes/SELECT-1/terminals`, { waitUntil: "domcontentloaded" });
    await openFirstWindow(page);
    await openWindowAt("SELECT-1", join(changeDir, "2024", "notes"));
    await openWindowAt("SELECT-1", join(changeDir, "src", "2024", "docs"));
    const outside = await openWindowAt("SELECT-1", join(tmp, "repos", "alpha"));
    const outsideWhere = outside.find((window) => window.where?.startsWith("/"))?.where ?? "";
    expect(outsideWhere.endsWith(join("repos", "alpha"))).toBe(true);
    await page.waitForFunction(
      () => document.querySelectorAll(".change-tabs [data-window-index]").length >= 4,
      null,
      { timeout: 30_000 },
    );

    await openSelectDialog(page);
    await page.waitForFunction(
      () => document.querySelectorAll(".select-terminal-dialog .terminal-row").length >= 4,
    );

    // Each row carries the window's icon, its name and where it is. The place is the
    // change-relative path, not the bare basename a name falls back to.
    const rows = await dialogRows(page);
    expect(rows.length).toBe(4);
    expect(rows.every((row) => row.icon === 1)).toBe(true);
    // The rows carry the names the tabs carry, in the row's order. A name follows the window's
    // process, which changes as each new shell starts (`sh` becomes `bash`), so the two are compared
    // once both have settled rather than in one read that can straddle the change.
    const labelsOf = async (): Promise<{ rows: string[]; tabs: string[] }> => ({
      rows: (await dialogRows(page)).map((row) => row.label),
      tabs: (await page.locator(".change-tabs [data-window-index] .label").allTextContents()).map((label) =>
        label.trim(),
      ),
    });
    // The read that matched is the one asserted on: a second read could straddle the next change.
    let labels = await labelsOf();
    await waitFor(
      "the dialog's rows and the tabs to carry the same names",
      async () => {
        labels = await labelsOf();
        return JSON.stringify(labels.rows) === JSON.stringify(labels.tabs);
      },
      budget(10_000),
    );
    expect(labels.rows).toEqual(labels.tabs);
    // A window you open leads the row: the newest is the pane outside the change, then the two
    // nested directories, then the change root, which says the change's own directory name.
    expect(rows.map((row) => row.where)).toEqual([outsideWhere, "src/2024/docs", "2024/notes", "SELECT-1"]);
    expect(rows[0]?.current).toBe(true);

    // The place box truncates from the head, which is why it is right-to-left, but the path keeps
    // its own direction: measured from the rendered glyphs, every place's characters advance left
    // to right, and the absolute path's leading slash is its leftmost character. A box direction
    // reaching the text would put the slash at the far right (`tmp/x/`) and a leading number at
    // the end (`notes/2024`).
    const places = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".select-terminal-dialog .terminal-row .where")].map(
        (box) => {
          // The isolated run the box holds, in the shape the dialog renders it.
          const run = box.firstElementChild ?? box;
          const text = run.firstChild;
          const whole = text?.textContent ?? "";
          const xs =
            text === null
              ? []
              : [...whole].map((_, at) => {
                  const range = document.createRange();
                  range.setStart(text, at);
                  range.setEnd(text, at + 1);
                  return range.getBoundingClientRect().x;
                });
          return { where: whole, xs };
        },
      ),
    );
    expect(places.map((place) => place.where)).toEqual(rows.map((row) => row.where));
    for (const place of places) {
      expect(place.xs.length).toBe([...place.where].length);
      for (let at = 1; at < place.xs.length; at++) {
        expect(place.xs[at]).toBeGreaterThan(place.xs[at - 1]!);
      }
    }
    const absolute = places.find((place) => place.where === outsideWhere)!;
    expect(absolute.where.startsWith("/")).toBe(true);
    expect(Math.min(...absolute.xs)).toBe(absolute.xs[0]!);

    // Escape closes the list and leaves the window on screen where it was.
    await page.keyboard.press("Escape");
    await page.waitForSelector(".select-terminal-dialog[open]", { state: "detached" });
    expect(
      await page.evaluate(() =>
        document.querySelector('.window-tab[data-window-index="0"]')?.classList.contains("current"),
      ),
    ).toBe(true);

    // The key again, and `2`: the second row's window — named by id, since the number only says
    // where in the list it sits — becomes the one on screen.
    await openSelectDialog(page);
    await page.keyboard.press("2");
    await page.waitForSelector(".select-terminal-dialog[open]", { state: "detached" });
    await waitForCurrentTab(page, rows[1]!.id);
  });
}, 60_000);

test("the select-terminal dialog's arrows, Enter and `0` pick the row they name", async () => {
  if (!usable) return;
  await withPage(browser, async (page) => {
    await page.goto(`${url}/changes/KEYS-1/terminals`, { waitUntil: "domcontentloaded" });
    await openFirstWindow(page);
    // Ten windows, so the last row has the `0` chip and the list is long enough for the arrows to
    // have somewhere to go.
    for (let at = 1; at < 10; at++) await openWindowAt("KEYS-1", join(tmp, "changes", "KEYS-1"));
    await page.waitForFunction(
      () => document.querySelectorAll(".change-tabs [data-window-index]").length >= 10,
      null,
      { timeout: 60_000 },
    );

    // The tenth row carries `0`: the row past the ninth has no digit of its own.
    await openSelectDialog(page);
    const rows = await dialogRows(page);
    expect(rows.length).toBe(10);
    expect(rows.map((row) => row.number)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"]);
    // The dialog opens on the window on screen, and `ArrowDown` walks off it: the row it lands on
    // is the one `Enter` takes.
    expect(rows[0]?.current).toBe(true);
    await page.keyboard.press("ArrowDown");
    expect(await highlightedRow(page)).toBe(rows[1]!.id);
    await page.keyboard.press("Enter");
    await page.waitForSelector(".select-terminal-dialog[open]", { state: "detached" });
    await waitForCurrentTab(page, rows[1]!.id);

    // `0` is the tenth row, not a tenth of the way down the list.
    await openSelectDialog(page);
    await page.keyboard.press("0");
    await page.waitForSelector(".select-terminal-dialog[open]", { state: "detached" });
    await waitForCurrentTab(page, rows[9]!.id);

    // `ArrowUp` walks back up the list the same way.
    await openSelectDialog(page);
    await page.keyboard.press("ArrowUp");
    expect(await highlightedRow(page)).toBe(rows[8]!.id);
    await page.keyboard.press("ArrowUp");
    expect(await highlightedRow(page)).toBe(rows[7]!.id);
    await page.keyboard.press("Enter");
    await page.waitForSelector(".select-terminal-dialog[open]", { state: "detached" });
    await waitForCurrentTab(page, rows[7]!.id);
  });
}, 180_000);

test("the new-terminal dialog shows its keys only when the keyboard opened it", async () => {
  if (!usable) return;
  await withPage(browser, async (page) => {
    await page.goto(`${url}/changes/STARTED-1/terminals`, { waitUntil: "domcontentloaded" });
    await openFirstWindow(page);

    // The pointer pressed the "+" tab: no keycaps, and no key line in the footer.
    await page.locator(".change-tabs button.window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    expect(await page.locator(".new-terminal-dialog kbd").count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });

    // The leader key did: the chips say which key picks which choice, and the footer says the rest.
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    await page.keyboard.press("g");
    await page.waitForSelector(".new-terminal-dialog[open]");
    expect(await page.locator(".new-terminal-dialog .choice kbd").count()).toBe(2);
    expect(await page.locator(".new-terminal-dialog footer kbd").count()).toBe(4);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
  });
}, 40_000);
