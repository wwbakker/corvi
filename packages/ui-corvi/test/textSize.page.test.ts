import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { budget } from "@corvi/test-support/wait";
import { trafficLightInset } from "../src/domain/chrome.ts";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE } from "./page/server.ts";

/**
 * The two text sizes of Settings → Appearance: the terminal's, handed to the terminal slot
 * (`data-font-size` on the stub), and the interface's, which asks the app window for a zoom. The
 * window here is a fake that records what it was asked; the zoom itself is Electron's.
 */
const { usable, open } = await usePageHarness("text-size");

type Zooms = { zooms: number[]; fromTab?: (change: string) => void };

const zoomHost = (): void => {
  const win = window as unknown as Zooms & { corviHost?: unknown };
  win.zooms = [];
  win.corviHost = {
    platform: "darwin",
    notify: () => {},
    onOpenWindow: () => {},
    setContextMenu: () => {},
    restart: () => {},
    setZoom: (factor: number) => win.zooms.push(factor),
    onTextSize: (callback: (change: string) => void) => {
      win.fromTab = callback;
    },
  };
};

const lastZoom = (page: Page): Promise<number | undefined> =>
  page.evaluate(() => (window as unknown as Zooms).zooms.at(-1));

const openAppearance = async (page: Page): Promise<void> => {
  await page.goto(new URL("/settings", page.url()).href, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".settings-tree");
  await page.locator(".settings-tree").getByRole("button", { name: "Appearance", exact: true }).click();
  await page.waitForSelector(".theme-choices");
};

test.skipIf(!usable)(
  "the terminal's text size is set in Settings, reaches the terminal, and is remembered",
  async () => {
    const page = await open("/");
    await openAppearance(page);
    const size = page.getByRole("group", { name: "Terminal text size" });
    expect(await size.locator("output").textContent()).toBe("13 px");
    expect(await size.getByRole("button", { name: "Reset terminal text size" }).isDisabled()).toBe(true);
    await size.getByRole("button", { name: "Larger terminal text size" }).click();
    await size.getByRole("button", { name: "Larger terminal text size" }).click();
    expect(await size.locator("output").textContent()).toBe("15 px");

    await page.goto(new URL(`/changes/${CHANGE.id}/terminals`, page.url()).href, {
      waitUntil: "domcontentloaded",
    });
    const pane = page.locator(".stub-terminal");
    await pane.waitFor({ timeout: budget(15_000) });
    expect(await pane.getAttribute("data-font-size")).toBe("15");

    await openAppearance(page);
    await size.getByRole("button", { name: "Reset terminal text size" }).click();
    expect(await size.locator("output").textContent()).toBe("13 px");
  },
  60_000,
);

test.skipIf(!usable)(
  "the interface size scales the app window, from Settings and by its keys, and is remembered",
  async () => {
    const page = await open("/", {}, { init: zoomHost });
    await openAppearance(page);
    const size = page.getByRole("group", { name: "Interface size" });
    expect(await lastZoom(page)).toBe(1);
    await size.getByRole("button", { name: "Larger interface size" }).click();
    expect(await lastZoom(page)).toBe(1.1);
    await page.keyboard.press("Control+Equal");
    expect(await lastZoom(page)).toBe(1.25);
    // Settings follows a size the keys changed.
    expect(await size.locator("output").textContent()).toBe("125%");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".settings-tree");
    expect(await lastZoom(page)).toBe(1.25);
    // The traffic lights are not scaled, so the zoomed page leaves them fewer of its own pixels.
    const inset = await page.evaluate(() =>
      getComputedStyle(document.querySelector(".hosted")!).getPropertyValue("--traffic-inset"),
    );
    expect(inset).toBe(`${trafficLightInset(1.25)}px`);

    await page.keyboard.press("Control+Digit0");
    expect(await lastZoom(page)).toBe(1);

    // A chord the window read in a browser tab does what the page's own does.
    await page.evaluate(() => (window as unknown as Zooms).fromTab!("larger"));
    expect(await lastZoom(page)).toBe(1.1);
    await page.evaluate(() => (window as unknown as Zooms).fromTab!("reset"));
    expect(await lastZoom(page)).toBe(1);

    // A smaller page leaves the lights more of its pixels, and the column widens to keep clear.
    await page.keyboard.press("Control+Minus");
    await page.keyboard.press("Control+Minus");
    expect(await lastZoom(page)).toBe(0.8);
    const column = await page.locator(".sidebar").evaluate((nav) => nav.getBoundingClientRect().width);
    expect(column).toBeGreaterThanOrEqual(160 + trafficLightInset(0.8));
  },
  60_000,
);

test.skipIf(!usable)(
  "a narrow page, as a large interface makes it, keeps the theme cards' text off their previews",
  async () => {
    const page = await open("/", {}, { viewport: { width: 1000, height: 800 } });
    await openAppearance(page);
    const gaps = await page
      .locator(".theme-choice")
      .evaluateAll((cards) =>
        cards.map(
          (card) =>
            card.querySelector(".blurb")!.getBoundingClientRect().left -
            card.querySelector(".preview")!.getBoundingClientRect().right,
        ),
      );
    expect(gaps.length).toBeGreaterThan(0);
    expect(Math.min(...gaps)).toBeGreaterThan(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a browser keeps its own zoom: no interface size, and its keys are left alone",
  async () => {
    const page = await open("/");
    await openAppearance(page);
    expect(await page.getByRole("group", { name: "Interface size" }).count()).toBe(0);
    const prevented = await page.evaluate(() => {
      const event = new KeyboardEvent("keydown", {
        key: "=",
        code: "Equal",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(prevented).toBe(false);
  },
  60_000,
);
