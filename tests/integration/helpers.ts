/**
 * The fixtures of the integration workspace: the page tests against the real server, the
 * application's cross-workspace tests and the tests of `scripts/`. The server's fixtures are its own
 * (`apps/server/test/helpers.ts`, re-exported here, isolated roots included); what any workspace's
 * tests share is `@corvi/test-support`. Here are only the page-test pieces that need the
 * assembled app: the fresh-bundle tripwire, the browser launch that applies it, and the app's
 * first-window gesture.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isCurrentPage } from "@corvi/web/build";
import type { Browser, Page } from "playwright";
import { browserAvailable, launchBrowser } from "@corvi/test-support/browser";

export * from "../../apps/server/test/helpers.ts";

export {
  browserAvailable,
  capturePageFailure,
  closePages,
  headlessFor,
  launchBrowser,
  settleLayout,
  VIEWPORT,
  watchPage,
  withPage,
} from "@corvi/test-support/browser";

/** The page tests read their UI in the built bundle (`apps/web/dist`), not in the sources it is
 * built from — and a bare `bun test` after an edit runs whatever the last build left, so every
 * page assertion then reads yesterday's UI with nothing to say so
 * (docs/guides/testing.md). This is the tripwire: before a page is driven, a bundle that is not what
 * the sources make is refused, and the message names the build that fixes it. `bun run test`
 * builds first and cannot trip it. The directory is a parameter so a fixture can pin the rule
 * (tests/integration/app/webBundle.test.ts). */
export const requireFreshWebBundle = async (
  dist: string = join(import.meta.dir, "..", "..", "apps", "web", "dist"),
): Promise<void> => {
  // A file that is not there is a bundle that was never built.
  const read = (name: string): Promise<Uint8Array> =>
    readFile(join(dist, name)).catch(() => new Uint8Array());
  if (!(await isCurrentPage(read)))
    throw new Error(
      "apps/web/dist is stale — not what its sources make (apps/web/src and the packages it bundles), " +
        "so the page tests would serve old UI. " +
        "Run `bun run build:web` first (or `bun run test`, which builds).",
    );
};

/** Fill the caller's `let browser: Browser` with the browser a page test drives, and say whether
 * there was one to fill it with. A browser that is not installed is a skip: the rest of Corvi works
 * without one, so a red suite would only report the machine. One that is installed and cannot start
 * is a failure — that is a broken install or a headed run with no display, and it must say so rather
 * than skip. A bundle the web sources do not make is refused before the browser starts: a page test
 * must not read yesterday's UI. Tests guard on `usable` before using the browser. */
export const openBrowser = async (assign: (browser: Browser) => void): Promise<boolean> => {
  if (!(await browserAvailable())) return false;
  await requireFreshWebBundle();
  assign(await launchBrowser());
  return true;
};

/** Open a change's first terminal window the way a person does: the row's "+" tab, then `1` in
 * the dialog. A window is created only by an explicit open, so a test that expects a shell opens
 * one rather than relying on arriving at the page. The page is a change's page already — the tab
 * row is what carries the "+" — and the dialog's success leaves it on the terminal view, where
 * the pane attaches to the window it just made. */
export const openFirstWindow = async (page: Page): Promise<void> => {
  await page.locator(".change-tabs button.window-tab.new").click();
  await page.waitForSelector(".new-terminal-dialog[open]");
  await page.keyboard.press("1");
  await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
  await page.waitForSelector(".change-tabs [data-window-index]");
};
