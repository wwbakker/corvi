import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { budget } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE } from "./page/server.ts";

/**
 * The monospace font through the UI: the stack every monospace surface reads keeps the bundled
 * Nerd Fonts symbols behind the text faces, a face chosen in Settings → Appearance goes in front of
 * them and is remembered per device, and a build without the symbols font still opens terminals
 * and says why its icons are boxes.
 *
 * The terminal here is the test page's stub, which shows the font stack the UI hands its slot
 * (`data-font`). That the server serves the font, and that the real terminal and editor draw the
 * icons with it, need the app's build and stay with the app's page tests (`monoFont.page.test.ts`
 * there). The fake serves no fonts, which is the "without the symbols font" case.
 */
const { usable, open } = await usePageHarness("mono-font");

const SYMBOLS = "Symbols Nerd Font Mono";

/** The cookie the page keeps the choice in (`src/app-root/monoFont.ts`). */
const FONT_COOKIE = "corvi:mono-font";

/** The font stack the UI handed the terminal it composes, once the pane is mounted. */
const terminalFontFamily = async (page: Page): Promise<string> => {
  await page.goto(new URL(`/changes/${CHANGE.id}/terminals`, page.url()).href, {
    waitUntil: "domcontentloaded",
  });
  const pane = page.locator(".stub-terminal");
  await pane.waitFor({ timeout: budget(15_000) });
  return (await pane.getAttribute("data-font")) ?? "";
};

const openAppearance = async (page: Page): Promise<void> => {
  await page.goto(new URL("/settings", page.url()).href, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".settings-tree");
  await page.locator(".settings-tree").getByRole("button", { name: "Appearance", exact: true }).click();
  await page.waitForSelector(".theme-choices");
};

test.skipIf(!usable)(
  "the terminal's stack keeps the bundled symbols behind the text faces",
  async () => {
    const page = await open("/");
    const family = await terminalFontFamily(page);
    expect(family).toContain(`"${SYMBOLS}"`);
    // The text faces come first: the symbols font only fills in what they lack.
    expect(family.indexOf(SYMBOLS)).toBeGreaterThan(family.indexOf("Menlo"));
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "a font chosen in Settings goes in front of the stack, reaches the terminal, and is remembered",
  async () => {
    const page = await open("/");
    await openAppearance(page);
    const field = page.getByRole("textbox", { name: "Monospace font" });
    await field.fill("Courier New");
    // It applies as typed: no Save, no reload.
    await page.waitForFunction(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--font-mono").includes("Courier New"),
    );

    // The tip says where a system lists its fonts, on hover and on keyboard focus.
    const info = page.getByRole("button", { name: "Finding a font's name" });
    await info.hover();
    expect(await page.getByRole("tooltip").isVisible()).toBe(true);
    expect(await page.getByRole("tooltip").textContent()).toContain("Font Book");
    await page.mouse.move(0, 0);
    expect(await page.getByRole("tooltip").isVisible()).toBe(false);
    await field.focus();
    await page.keyboard.press("Shift+Tab");
    expect(await page.getByRole("tooltip").isVisible()).toBe(true);

    // The chosen face leads; the text fallbacks and the icons stay behind it.
    const family = await terminalFontFamily(page);
    expect(family).toStartWith('"Courier New"');
    expect(family).toContain(SYMBOLS);

    // This device's choice: still there on a fresh visit.
    await openAppearance(page);
    expect(await page.getByRole("textbox", { name: "Monospace font" }).inputValue()).toBe("Courier New");

    // Emptying the field returns to the page's own stack.
    await page.getByRole("textbox", { name: "Monospace font" }).fill("");
    await page.waitForFunction(
      () =>
        !getComputedStyle(document.documentElement).getPropertyValue("--font-mono").includes("Courier New"),
    );
    const cookie = (await page.context().cookies()).find((c) => c.name === FONT_COOKIE);
    expect(cookie?.value ?? "").toBe("");
    expect(await terminalFontFamily(page)).not.toContain("Courier New");
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "without the symbols font, terminals still open and Settings says why icons are boxes",
  async () => {
    // The fake serves no fonts at all.
    const page = await open("/");
    expect(await terminalFontFamily(page)).toContain("Menlo");

    await openAppearance(page);
    await page.waitForSelector(".mono-font small.warn");
    expect(await page.locator(".mono-font small.warn").textContent()).toContain("bun run fonts");
  },
  budget(60_000),
);
