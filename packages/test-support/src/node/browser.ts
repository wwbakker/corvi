/**
 * The browser a page test drives, the page it drives at the shared viewport, the layout wait a
 * measurement needs, and the evidence a failing page leaves behind: shared by every page test and
 * by the screenshot walks (`scripts/screens`). Nothing here has import-time side effects, so a
 * script importing it does not look like a test run to `scripts/clean-test.ts`.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
} from "playwright";
import { budget } from "./wait.ts";

/** The console and page errors of each watched page. A failure is often explained by what the
 * page said before the expect, and `page` reads nothing from the past unless it listened. */
const consoleLines = new WeakMap<Page, string[]>();

/** Start recording a page's console errors and page errors for the failure record. Idempotent, so
 * every creation path can call it without knowing whether another already did. */
export const watchPage = (page: Page): Page => {
  if (consoleLines.has(page)) return page;
  const lines: string[] = [];
  consoleLines.set(page, lines);
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      if (lines.length < 200) lines.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => {
    if (lines.length < 200) lines.push(`pageerror: ${error.message}`);
  });
  return page;
};

/** One artifact's file-system stem: the page's path, made safe and recognisable. */
const artifactStem = (label: string, page: Page): string => {
  let path: string;
  try {
    const url = new URL(page.url());
    path = url.protocol === "http:" || url.protocol === "https:" ? url.pathname : "";
  } catch {
    path = "";
  }
  const slug = `${label}-${path}`
    .replace(/[^a-z0-9]+/gi, "-")
    // The line above leaves at most one dash in a row, so one at each end is all there is to trim
    // (and a single-dash pattern cannot backtrack on a long run of them).
    .replace(/^-|-$/g, "")
    .toLowerCase()
    .slice(0, 80);
  return slug === "" ? "page" : slug;
};

/** What a page looked like: the measurements a failing layout expect would otherwise have to
 * restate, and the metrics that say which box is overflowing which. Computed styles are read for
 * the properties the shell's flex chain depends on. */
const pageRecord = async (page: Page): Promise<Record<string, unknown>> => {
  const selectors = [
    ".app",
    ".app-body",
    ".content",
    ".page",
    ".change-chrome",
    ".change-tabs",
    ".window-tabs",
    ".widgets",
    ".column",
    ".widget",
    ".md-editor",
  ];
  const layout = await page
    .evaluate((wanted: string[]) => {
      const boxOf = (element: Element): Record<string, unknown> => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          tag: element.tagName.toLowerCase(),
          class: element.className,
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          scrollWidth: (element as HTMLElement).scrollWidth,
          scrollHeight: (element as HTMLElement).scrollHeight,
          clientWidth: (element as HTMLElement).clientWidth,
          clientHeight: (element as HTMLElement).clientHeight,
          display: style.display,
          position: style.position,
          overflowY: style.overflowY,
          minHeight: style.minHeight,
          heightStyle: style.height,
          flex: style.flex,
        };
      };
      return wanted.map((selector) => {
        const element = document.querySelector(selector);
        return element === null
          ? { selector, present: false }
          : { selector, present: true, ...boxOf(element) };
      });
    }, selectors as string[])
    .catch(() => []);

  return {
    url: page.url(),
    viewport: page.viewportSize(),
    document: await page
      .evaluate(() => ({
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        contentScrollTop: document.querySelector<HTMLElement>(".content")?.scrollTop ?? null,
        activeElement:
          document.activeElement === null
            ? null
            : `${document.activeElement.tagName.toLowerCase()}.${document.activeElement.className}`,
      }))
      .catch(() => null),
    layout,
    console: consoleLines.get(page) ?? [],
  };
};

/** Write the screenshot, the DOM and the measurements under `CORVI_TEST_ARTIFACTS`, where CI
 * uploads them on a failed run. Used both for a page a test threw on and for the pages left open
 * at the end of a file. */
const recordPage = async (page: Page, stem: string): Promise<void> => {
  const directory = process.env.CORVI_TEST_ARTIFACTS;
  if (directory === undefined) return;
  const base = join(directory, stem);
  const record = await pageRecord(page).catch(() => ({
    url: page.url(),
    console: consoleLines.get(page) ?? [],
  }));
  await writeFile(`${base}.json`, JSON.stringify(record, null, 2)).catch(() => undefined);
  await page.screenshot({ path: `${base}.png` }).catch(() => undefined);
  await page
    .content()
    .then((html) => writeFile(`${base}.html`, html))
    .catch(() => undefined);
};

/** Leave evidence for a page a test threw on, without replacing that test's own failure. */
export const capturePageFailure = async (page: Page, error: unknown): Promise<void> => {
  const directory = process.env.CORVI_TEST_ARTIFACTS;
  if (directory === undefined) return;
  try {
    await mkdir(directory, { recursive: true });
    const stem = `${artifactStem("failure", page)}-${Date.now()}`;
    await recordPage(page, stem);
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    await writeFile(join(directory, `${stem}-error.txt`), `${message}\n`).catch(() => undefined);
  } catch {
    // Evidence must never replace the failure it is evidence of.
  }
};

/** Close every page the browser still has open — and record each one first when
 * `CORVI_TEST_ARTIFACTS` names a directory (CI uploads it on failure), so a failed test leaves
 * what it saw behind it rather than only what its expects could say. A test that fails mid-way
 * often skips its own `page.close()`: the pages still open at this moment are exactly the ones
 * worth keeping and closing, because a page left open keeps its pty attached and the next
 * test's client-count gates could never be satisfied. */
export const closePages = async (
  browser: { readonly contexts: () => readonly BrowserContext[] } | undefined,
  label: string,
): Promise<void> => {
  const directory = process.env.CORVI_TEST_ARTIFACTS;
  const pages = (browser?.contexts() ?? []).flatMap((context) => context.pages());
  if (directory !== undefined && pages.length > 0) {
    await mkdir(directory, { recursive: true });
    for (const [index, page] of pages.entries()) {
      await recordPage(page, `${artifactStem(label, page)}-${Date.now()}-${index}`);
    }
  }
  for (const page of pages) await page.close().catch(() => undefined);
};

/** Whether the browser is installed on this machine. A missing browser is a skip, not a failure:
 * the rest of Corvi works without one, so a red suite would only report the machine. */
export const browserAvailable = async (): Promise<boolean> => {
  try {
    return await Bun.file(chromium.executablePath()).exists();
  } catch {
    return false;
  }
};

/** Whether a run shows the browser window, read from the environment it is given. `CORVI_HEADED`
 * set to anything opens it — `bun run test:e2e:headed`, and `scripts/screens/shot.ts`, which reads the same
 * name the same way. Headless otherwise, because CI has no display and that is the run the suite is
 * judged in. Pure and exported so a unit test can pin the switch without starting a browser. */
export const headlessFor = (environ: Readonly<Record<string, string | undefined>>): boolean =>
  !environ.CORVI_HEADED;

/** The browser a page test drives: Chromium, because the app's window is Electron and Electron is
 * Chromium. The flags keep a window that other windows cover compositing, so a watched run shows
 * the page the test reads rather than a frame from whenever it last painted. */
export const launchBrowser = async (
  options: {
    /** Set by a script that traps SIGINT itself and closes the browser in its own cleanup.
     * Playwright otherwise installs a SIGINT handler of its own that closes every browser and
     * exits the process (130) a few milliseconds later, before a cleanup that is still awaiting
     * `browser.close()` has removed anything else. A test leaves it unset: `bun test` owns Ctrl+C. */
    readonly ownsSigint?: boolean;
  } = {},
): Promise<Browser> => {
  const browser = await chromium.launch({
    headless: headlessFor(process.env),
    args: ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"],
    ...(options.ownsSigint ? { handleSIGINT: false } : {}),
  });
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (pageOptions) => {
    try {
      return await newPage(pageOptions);
    } catch (error) {
      throw (await isGone(browser)) ? new BrowserGoneError({ cause: error }) : error;
    }
  };
  return browser;
};

/** A page asked of a browser whose process has ended. In a test run that is what an earlier test's
 * timeout does: Bun then ends every process the file started, the browser and a test server alike.
 * The message says so, because each later test of the file fails with it. */
export class BrowserGoneError extends Error {
  constructor(options?: ErrorOptions) {
    super(
      "the browser has ended: an earlier test in this file timed out, and Bun then ended every process " +
        "the file had started. Look at that test; this one did not run.",
      options,
    );
    this.name = "BrowserGoneError";
  }
}

/** Whether a browser that could not open a page has ended. Its connection closes a moment after the
 * process does, so `isConnected()` alone still says it is there. */
const isGone = async (browser: Browser): Promise<boolean> => {
  if (!browser.isConnected()) return true;
  const closed = Promise.withResolvers<boolean>();
  const onClosed = (): void => closed.resolve(true);
  browser.once("disconnected", onClosed);
  const timer = setTimeout(() => closed.resolve(false), budget(2_000));
  try {
    return await closed.promise;
  } finally {
    clearTimeout(timer);
    browser.off("disconnected", onClosed);
  }
};

/** One test file's browser, started again when a test's timeout ended it. */
export type FileBrowser = {
  readonly newPage: (options?: BrowserContextOptions) => Promise<Page>;
  readonly contexts: () => readonly BrowserContext[];
  readonly close: () => Promise<void>;
};

/** The browser of a file whose tests need nothing else that a timeout ends: the page harnesses, whose
 * servers run in the test's own process. After a timeout the next page starts a new browser, so one
 * stuck test is one failure. A file with a test server of its own has lost that too, and uses
 * `launchBrowser`, whose next page says what happened. */
export const launchFileBrowser = async (): Promise<FileBrowser> => {
  let browser = await launchBrowser();
  return {
    newPage: async (options) => {
      try {
        return await browser.newPage(options);
      } catch (error) {
        if (!(error instanceof BrowserGoneError)) throw error;
        process.stderr.write("the browser ended with a test that timed out: starting another\n");
        browser = await launchBrowser();
        return browser.newPage(options);
      }
    },
    contexts: () => browser.contexts(),
    close: () => browser.close(),
  };
};

/** The viewport the page tests drive, and the numbers a layout assertion reads. */
export const VIEWPORT = { width: 1280, height: 900 } as const;

/** Run `body` on a fresh page at the shared viewport, closing it whatever happens. A page that is
 * not closed keeps its pty attached and the next test's client gates cannot be satisfied. */
export const withPage = async <T>(
  browser: Browser,
  body: (page: Page) => Promise<T>,
  viewport: { readonly width: number; readonly height: number } = VIEWPORT,
): Promise<T> => {
  const page = watchPage(await browser.newPage({ viewport }));
  try {
    return await body(page);
  } catch (error) {
    // The page is closed below; without this the failure leaves only the expect's numbers.
    await capturePageFailure(page, error);
    throw error;
  } finally {
    await page.close().catch(() => undefined);
  }
};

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
