/**
 * Clicking a page into a state, by selector: what `--click` means in both `bun run shot` and
 * `bun run shot:fake`. Each selector is waited for until it is visible, then clicked; one that
 * never shows up, or shows up and cannot take the click, is a `NotFound` naming it.
 */
import { errors, type Page } from "playwright";

/** How long a clicked or captured selector may take to show up. */
export const APPEAR_MS = 10_000;

/** A selector that never showed up, or showed up and could not be clicked in time: the run fails,
 * with a picture of what was there instead. */
export class NotFound extends Error {}

/** Wait for `selector` to be visible; `what` names the flag it came from in the error. */
export const appeared = async (page: Page, selector: string, what: string): Promise<void> => {
  try {
    await page.locator(selector).first().waitFor({ state: "visible", timeout: APPEAR_MS });
  } catch {
    throw new NotFound(`${what} ${selector} did not appear within ${APPEAR_MS / 1000}s`);
  }
};

/** Click each selector in order, each once it is visible, running `after` between clicks (a
 * settle, so the next selector is looked for in the page the click made). */
export const clickThrough = async (
  page: Page,
  selectors: readonly string[],
  after: (page: Page) => Promise<void> = async () => undefined,
): Promise<void> => {
  for (const selector of selectors) {
    await appeared(page, selector, "--click");
    try {
      await page.locator(selector).first().click({ timeout: APPEAR_MS });
    } catch (error) {
      // Visible but covered, or moving: Playwright waits for it to take the click, then gives up.
      if (!(error instanceof errors.TimeoutError)) throw error;
      throw new NotFound(`--click ${selector} appeared but could not be clicked within ${APPEAR_MS / 1000}s`);
    }
    await after(page);
  }
};
