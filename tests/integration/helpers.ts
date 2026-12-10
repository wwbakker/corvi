/**
 * The fixtures of the integration workspace: the page tests against the real server, the
 * application's cross-workspace tests and the tests of `scripts/`. The server's fixtures are its own
 * (`apps/server/test/helpers.ts`, re-exported here, isolated roots included); what any workspace's
 * tests share is `@corvi/test-support`. Here are only the page-test pieces that need the
 * assembled app: the fresh-bundle tripwire, the browser launch that applies it, and the app's
 * first-window gesture.
 */
import { readdirSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { bundledSourceDirs } from "@corvi/web/build";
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

/** The newest mtime among the files under a directory; 0 when there is nothing there. */
const newestFile = (dir: string): number => {
  let newest = 0;
  let entries: string[];
  try {
    entries = readdirSync(dir, { recursive: true, encoding: "utf8" });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const stat = statSync(join(dir, entry));
    if (stat.isFile() && stat.mtimeMs > newest) newest = stat.mtimeMs;
  }
  return newest;
};

/** The page tests read their UI in the built bundle (`apps/web/dist`), not in the sources it is
 * built from — and a bare `bun test` after an edit runs whatever the last build left, so every
 * page assertion then reads yesterday's UI with nothing to say so
 * (docs/guides/testing.md). This is the tripwire: before a page is driven, a bundle older than
 * the newest source is refused, and the message names the build that fixes it. `bun run test`
 * builds first and cannot trip it. The bundle also carries the UI packages it composes
 * (`packages/ui-*`), so their sources count too. The directories are parameters so a fixture can
 * pin the rule (tests/integration/app/webBundle.test.ts). */
export const requireFreshWebBundle = (
  webDir: string = join(import.meta.dir, "..", "..", "apps", "web"),
  bundledSources: readonly string[] = bundledSourceDirs(),
): void => {
  const sources = Math.max(newestFile(join(webDir, "src")), ...bundledSources.map(newestFile));
  const built = newestFile(join(webDir, "dist"));
  if (built === 0 || sources > built) {
    throw new Error(
      "apps/web/dist is stale — older than its sources (apps/web/src, packages/ui-*), " +
        "so the page tests would serve old UI. " +
        "Run `bun run build:web` first (or `bun run test`, which builds).",
    );
  }
};

/** The ports `reservePort` picks from: below the range the OS assigns from when a socket asks for
 * port 0 (32768 and up on Linux, 49152 and up on macOS, by default). */
const RESERVED_PORTS = { first: 20_000, last: 32_767 } as const;

const reservedPorts = new Set<number>();

/** Whether a port can be bound now. Only a taken port is a "no"; any other failure is the caller's
 * to see. */
const canBind = (port: number): Promise<boolean> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(false) : reject(error),
    );
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

/** A port nothing listens on now, for a test to bind later. It is not held, but it is outside the
 * range the OS assigns from by default: a port from `listen(0)`, once closed, can be handed to the
 * next `listen(0)`, and then a remote that should be down is the test's own server. Never the same
 * port twice in one process. */
export const reservePort = async (): Promise<number> => {
  const { first, last } = RESERVED_PORTS;
  for (let attempt = 0; attempt < 100; attempt++) {
    const port = first + Math.floor(Math.random() * (last - first + 1));
    if (reservedPorts.has(port) || !(await canBind(port))) continue;
    reservedPorts.add(port);
    return port;
  }
  throw new Error(`no free port found between ${first} and ${last}`);
};

/** Fill the caller's `let browser: Browser` with the browser a page test drives, and say whether
 * there was one to fill it with. A browser that is not installed is a skip: the rest of Corvi works
 * without one, so a red suite would only report the machine. One that is installed and cannot start
 * is a failure — that is a broken install or a headed run with no display, and it must say so rather
 * than skip. A bundle older than the web sources is refused before the browser starts: a page test
 * must not read yesterday's UI. Tests guard on `usable` before using the browser. */
export const openBrowser = async (assign: (browser: Browser) => void): Promise<boolean> => {
  if (!(await browserAvailable())) return false;
  requireFreshWebBundle();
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
