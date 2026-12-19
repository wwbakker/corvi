import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { budget, until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, WINDOWS, type FakeOverrides } from "./page/server.ts";
import { change } from "./page/answers.ts";
import { fakeWorkflow } from "./page/workflow.ts";

/**
 * Who has the keyboard on a change's page (`useTerminalKeyboard.ts`): the terminal, unless something
 * else has a claim to it. The slot's stub has a field that takes the focus when the real pane would.
 * The real pane, with a shell behind it, is `tests/integration/e2e/terminal/terminal.test.ts`.
 */
const { usable, open, fake } = await usePageHarness("terminal-keyboard");

const input = (page: Page): Locator => page.locator(".stub-terminal-input");
const strip = (page: Page, title: string): Locator => page.locator(`.tool-strip .tool-tab[title="${title}"]`);

const hasFocus = (locator: Locator): Promise<boolean> =>
  locator.evaluate((element) => element.contains(document.activeElement));

const terminalHasKeyboard = async (page: Page): Promise<void> => {
  expect(await until(() => hasFocus(input(page)), true, budget(5_000))).toBe(true);
};

/** The time the page takes to decide, after a press or a moved focus, and more. */
const settled = (page: Page): Promise<unknown> =>
  page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 150)));

/** The terminal does not have the keyboard, once the page has decided. */
const terminalStaysWithout = async (page: Page): Promise<void> => {
  await settled(page);
  expect(await hasFocus(input(page))).toBe(false);
};

/** The change's page with the terminal on screen and the keyboard in it. */
const openChange = async (view: string, overrides?: FakeOverrides): Promise<Page> => {
  const page = await open(`/changes/${CHANGE.id}/${view}`, overrides);
  await input(page).waitFor({ timeout: budget(15_000) });
  await page.locator(".change-bar button", { hasText: "Actions" }).waitFor({ timeout: budget(5_000) });
  await input(page).click();
  await settled(page);
  return page;
};

const pickAction = async (page: Page, name: string): Promise<void> => {
  await page.locator(".change-bar button", { hasText: "Actions" }).click();
  await page.locator(".change-bar .menu-items").getByRole("button", { name }).click();
};

/** Press and release the mouse at the middle of an element, whatever covers it. */
const pressOn = async (page: Page, locator: Locator): Promise<void> => {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("the element is not on screen");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};

test.skipIf(!usable)(
  "a press on the strip, the panel's header, the sidebar or blank page leaves the keyboard with the terminal",
  async () => {
    const page = await openChange("terminals");
    const panel = page.locator(".change-panel");

    await strip(page, "Dashboard").click();
    await panel.waitFor({ timeout: budget(5_000) });
    await terminalHasKeyboard(page);

    await page.getByRole("button", { name: "Hide Dashboard" }).click();
    await panel.waitFor({ state: "detached", timeout: budget(5_000) });
    await terminalHasKeyboard(page);

    await strip(page, "Dashboard").click();
    await panel.waitFor({ timeout: budget(5_000) });
    await strip(page, "Dashboard").click();
    await panel.waitFor({ state: "detached", timeout: budget(5_000) });
    await terminalHasKeyboard(page);

    await pressOn(page, page.locator(".sidebar .resize"));
    await terminalHasKeyboard(page);

    await pressOn(page, page.locator(".change-bar .change-title"));
    await terminalHasKeyboard(page);
  },
  60_000,
);

test.skipIf(!usable)(
  "a dialog has the keyboard while it is open, and the terminal once it has closed",
  async () => {
    const page = await openChange("terminals");

    // The slot's sheet is removed while it is open; the profiles' dialog is closed and stays.
    await pickAction(page, "terminal cheat sheet");
    const sheet = page.locator(".stub-cheat-sheet");
    await sheet.waitFor({ timeout: budget(5_000) });
    await terminalStaysWithout(page);
    await sheet.getByRole("button", { name: "Close" }).click();
    await sheet.waitFor({ state: "detached", timeout: budget(5_000) });
    await terminalHasKeyboard(page);

    await pickAction(page, "Harness profiles…");
    const close = page.getByRole("button", { name: "close harnesses" });
    await close.waitFor({ timeout: budget(5_000) });
    await terminalStaysWithout(page);
    await page.keyboard.press("Escape");
    await close.waitFor({ state: "hidden", timeout: budget(5_000) });
    await terminalHasKeyboard(page);
  },
  60_000,
);

test.skipIf(!usable)(
  "the change's name keeps the keyboard while it is typed, and Enter gives it to the terminal",
  async () => {
    const page = await openChange("terminals", {
      handle: (request) =>
        request.method !== "GET" && request.path.startsWith(`/api/changes/${CHANGE.id}`)
          ? { ...change, title: "Renamed" }
          : undefined,
    });
    await pickAction(page, "Rename");
    const name = page.locator(".change-bar input.subject");
    await name.waitFor({ timeout: budget(5_000) });
    await terminalStaysWithout(page);
    await name.fill("Renamed");
    await page.keyboard.press("Enter");
    await terminalHasKeyboard(page);
  },
  60_000,
);

test.skipIf(!usable)(
  "a click in the open view gives the terminal the keyboard, except in a field or editor",
  async () => {
    const workflow = fakeWorkflow(fake, CHANGE.id);
    const page = await openChange("dashboard", { handle: workflow.handle });
    await page.locator(".change-panel .widgets").waitFor({ timeout: budget(5_000) });

    // Off the terminal first, so that having the keyboard is the click's doing.
    const clickInView = async (target: Locator): Promise<void> => {
      await strip(page, "Dashboard").focus();
      await terminalStaysWithout(page);
      await target.click();
      await terminalHasKeyboard(page);
    };
    await clickInView(page.locator(".change-panel .widgets"));
    await strip(page, "Workflow").click();
    const toggle = page.locator(".change-panel").getByRole("button", { name: "Disable", exact: true });
    await toggle.waitFor({ timeout: budget(5_000) });
    await clickInView(toggle);

    await strip(page, "Plan").click();
    await terminalHasKeyboard(page);

    const editor = page.locator(".md-editor .cm-content");
    await editor.click();
    await terminalStaysWithout(page);
    expect(await hasFocus(editor)).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "only an element that takes typing keeps the keyboard from the terminal when it is pressed",
  async () => {
    const page = await openChange("dashboard");
    await page.locator(".change-panel .widgets").waitFor({ timeout: budget(5_000) });
    /** Puts the element on top of the page, presses it, and answers whether the terminal has the keyboard. */
    const terminalAfterPressing = async (html: string): Promise<boolean> => {
      await input(page).click();
      await settled(page);
      await page.evaluate((markup) => {
        const box = document.createElement("div");
        box.id = "pressed";
        box.style.cssText = "position: fixed; top: 40%; left: 40%; z-index: 999";
        box.innerHTML = markup;
        document.body.append(box);
      }, html);
      const element = page.locator("#pressed > *");
      // Focused by hand too: a press on a frame is the frame's, and the page never hears it.
      await element.focus();
      await pressOn(page, element);
      await settled(page);
      const has = await hasFocus(input(page));
      await page.evaluate(() => document.querySelector("#pressed")?.remove());
      return has;
    };
    const types = [
      "<input>",
      '<input type="number">',
      "<textarea></textarea>",
      '<div contenteditable="true">text</div>',
      "<iframe></iframe>",
    ];
    for (const html of types) expect([html, await terminalAfterPressing(html)]).toEqual([html, false]);
    const pressed = [
      '<input type="checkbox">',
      '<input type="range">',
      "<button>press</button>",
      '<input readonly value="">',
      "<textarea readonly></textarea>",
    ];
    for (const html of pressed) expect([html, await terminalAfterPressing(html)]).toEqual([html, true]);
  },
  60_000,
);

test.skipIf(!usable)(
  "selected text stays selected, and a button reached with Tab keeps the keyboard",
  async () => {
    const page = await openChange("terminals");
    const selected = (): Promise<string> => page.evaluate(() => String(document.getSelection()).trim());
    await page.locator(".change-branch-name").dblclick();
    await terminalStaysWithout(page);
    expect(await selected()).toBe(CHANGE.id);

    // As Tab does: the focus moves to the button with no press.
    await input(page).click();
    await settled(page);
    await strip(page, "Plan").focus();
    await terminalStaysWithout(page);
    expect(await hasFocus(strip(page, "Plan"))).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "an earlier selection, or a release the page never heard, does not keep the keyboard from the terminal",
  async () => {
    const page = await openChange("terminals");
    /** A control that had the focus goes from the page, with no press. */
    const removeFocused = (): Promise<void> =>
      page.evaluate(() => {
        const button = document.createElement("button");
        document.body.append(button);
        // Keeps the page's selection, which focusing a field would clear.
        button.focus();
        button.remove();
      });

    await page.locator(".change-branch-name").dblclick();
    await terminalStaysWithout(page);
    expect(await page.evaluate(() => document.getSelection()?.isCollapsed)).toBe(false);
    await removeFocused();
    await terminalHasKeyboard(page);

    const name = await page.locator(".change-bar .change-name").boundingBox();
    if (name === null) throw new Error("the change's name is not on screen");
    await page.mouse.move(name.x + 2, name.y + name.height / 2);
    await page.mouse.down();
    await terminalStaysWithout(page);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await removeFocused();
    await terminalHasKeyboard(page);
  },
  60_000,
);

test.skipIf(!usable)(
  "a window opened while typing in the plan gets the keyboard",
  async () => {
    const page = await openChange("plan", {
      handle: (request) =>
        request.method === "POST" && request.path === `/api/changes/${CHANGE.id}/terminal/windows`
          ? WINDOWS
          : undefined,
    });
    await page.locator(".md-editor .cm-content").click();
    await page.getByRole("button", { name: "new terminal" }).click();
    const dialog = page.getByRole("dialog", { name: "new terminal" });
    await dialog.getByRole("radio", { name: /Shell/ }).click();
    await dialog.getByRole("button", { name: /^(Open|Start) / }).click();
    await dialog.waitFor({ state: "hidden", timeout: budget(5_000) });
    await terminalHasKeyboard(page);
  },
  60_000,
);

test.skipIf(!usable)(
  "hiding the plan with the leader while typing in it gives the terminal the keyboard",
  async () => {
    const page = await openChange("plan");
    await page.locator(".md-editor .cm-content").click();
    await page.keyboard.press("Control+Space");
    await page.locator(".leader-layer").waitFor({ timeout: budget(5_000) });
    await page.keyboard.press("a");
    await page.keyboard.press("1");
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(5_000) });
    await terminalHasKeyboard(page);
  },
  60_000,
);
