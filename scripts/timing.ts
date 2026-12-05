/**
 * Deadlines and layout settling for anything that drives a page: the browser tests and the
 * screenshot walks alike.
 *
 * They live in `scripts/` because tests and scripts both drive a page: `test/helpers.ts` has
 * import-time side effects (it mints a run token and makes a temp root as it loads), so a script
 * importing it would look like a test run to `scripts/clean-test.ts`. The test barrel re-exports
 * these two, and nothing here reads or writes anything but the page and the clock.
 */
import { budget } from "@corvi/test-support/wait";
import type { Page } from "playwright";

/** Deadlines are shared with the package tests (`@corvi/test-support/wait`), so one scale
 * governs every wait in a run. */
export { budget };

/** Wait until the page has stopped laying itself out: fonts are loaded, and the document and the
 * scrollable content keep the same size for a quiet window. A single read after `waitForSelector`
 * can land before a sibling card's first answer or a font's swap, which is what turns a layout
 * assertion into a flaky one. */
export const settleLayout = async (page: Page, budgetMs = budget(5_000)): Promise<void> => {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForFunction(
    (quietMs: number) => {
      const state = window as unknown as { __corviSettle?: { key: string; since: number } };
      const content = document.querySelector<HTMLElement>(".content");
      const key = [
        window.innerWidth,
        window.innerHeight,
        document.documentElement.scrollWidth,
        document.documentElement.scrollHeight,
        content?.scrollWidth ?? -1,
        content?.scrollHeight ?? -1,
        content?.clientWidth ?? -1,
        content?.clientHeight ?? -1,
      ].join(":");
      const now = performance.now();
      const since = state.__corviSettle?.key === key ? state.__corviSettle.since : now;
      state.__corviSettle = { key, since };
      return now - since >= quietMs;
    },
    budget(300),
    { polling: "raf", timeout: budgetMs },
  );
};
