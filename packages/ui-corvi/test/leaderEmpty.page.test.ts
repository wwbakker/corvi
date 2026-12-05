import { expect, test } from "bun:test";
import { budget } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";

/**
 * The column's groups when they are empty, through the page: a key that picks from a list is only
 * shown when the list has something to pick (src/app-root/keyboard/leader.tsx). Its slot stays, so
 * the keys below it do not move — but neither the cap nor the box is drawn, because a cap over
 * nothing is the same lie as a cap on a disabled control.
 *
 * The fake answers with no changes at all, the only way to see it.
 */
const { usable, open } = await usePageHarness("leader-empty");

test.skipIf(!usable)(
  "a list with nothing in it wears no key and no box",
  async () => {
    const page = await open("/", { answers: { "/api/changes": [] } });
    await page.waitForSelector(".sidebar .list");
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".leader-layer");
    // The column's other keys arrive with the same render; wait for one of them.
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".leader-key")].some((badge) => badge.textContent === "Y"),
    );

    const drawn = await page.evaluate(() => ({
      keys: [...document.querySelectorAll(".leader-key")].map((badge) => badge.textContent),
      outlines: document.querySelectorAll(".leader-outline").length,
    }));
    // E and R pick from the two lists, and there is nothing in either: no cap, and no box.
    expect(drawn.keys).not.toContain("E");
    expect(drawn.keys).not.toContain("R");
    expect(drawn.outlines).toBe(0);
    // The slots are still slots: the keys after the empty groups are where they always are.
    expect(drawn.keys).toContain("T");

    // Pressing the empty group's key does nothing at all — the mode stays, and nothing opens.
    await page.keyboard.press("e");
    expect(await page.locator(".leader-layer").count()).toBe(1);
    expect(new URL(page.url()).pathname).toBe("/");
  },
  budget(30_000),
);
