/**
 * Clicking a page into a state, by selector: what `--click` means in both `bun run shot` and
 * `bun run shot:fake`, and `shot:fake`'s `--context` (a right-click, for a context menu) and
 * `--check` (a checkbox ticked). Each selector is waited for until it is visible, then acted on; one
 * that never shows up, or shows up and cannot take the action, is a `NotFound` naming it.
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

/** One step into a state: a selector to click, or one to right-click (`context`) or to tick
 * (`check`). */
export type ClickStep = string | { readonly selector: string; readonly action: "context" | "check" };

/** The selector a step acts on. */
export const stepSelector = (step: ClickStep): string => (typeof step === "string" ? step : step.selector);

/** Do each step in order, each once its selector is visible, running `after` between them (a
 * settle, so the next selector is looked for in the page the step made). */
export const clickThrough = async (
  page: Page,
  steps: readonly ClickStep[],
  after: (page: Page) => Promise<void> = async () => undefined,
): Promise<void> => {
  for (const step of steps) {
    const selector = stepSelector(step);
    const action = typeof step === "string" ? "click" : step.action;
    await appeared(page, selector, `--${action}`);
    const target = page.locator(selector).first();
    try {
      if (action === "check") await target.check({ timeout: APPEAR_MS });
      else
        await target.click({
          timeout: APPEAR_MS,
          ...(action === "context" ? { button: "right" as const } : {}),
        });
    } catch (error) {
      // Visible but covered, or moving: Playwright waits for it to take the action, then gives up.
      if (!(error instanceof errors.TimeoutError)) throw error;
      throw new NotFound(
        `--${action} ${selector} appeared but could not take it within ${APPEAR_MS / 1000}s`,
      );
    }
    await after(page);
  }
};
