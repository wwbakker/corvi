/**
 * The setup every page test of the Corvi UI shares: the test page built once per file (the UI with
 * a stub in its terminal slot, `main.tsx`, and the UI's stylesheet), the fake API it talks to
 * (`server.ts`), and a browser. A test opens a path with the answers it needs on top of the fake's
 * defaults; after each test its pages are closed (and recorded when `CORVI_TEST_ARTIFACTS` is
 * set) and the fake is reset. `CORVI_FAKE_UNANSWERED=1` prints what the fake had no answer for.
 *
 * Skipped where the browser is missing: `usable` is false and nothing is built or started.
 */
import { afterAll, afterEach, beforeAll } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import {
  browserAvailable,
  closePages,
  launchBrowser,
  VIEWPORT,
  watchPage,
} from "@corvi/test-support/browser";
import { testTempDir } from "@corvi/test-support/temp";
import { budget } from "@corvi/test-support/wait";
import { startFakeCorvi, type FakeCorvi, type FakeOverrides } from "./server.ts";

export type PageHarness = {
  readonly usable: boolean;
  /** The fake the page talks to: what it was asked, and what it answers. */
  readonly fake: () => FakeCorvi;
  /** A fresh page on `path`, with `overrides` answering on top of the fake's defaults until the
   * test ends. */
  readonly open: (path: string, overrides?: FakeOverrides, options?: OpenOptions) => Promise<Page>;
};

export type OpenOptions = {
  /** The page's size; the shared `VIEWPORT` when left out. */
  readonly viewport?: { readonly width: number; readonly height: number };
  /** Run in the page before its own script, on every load: where a test puts what the desktop
   * app would have given the page, such as the host bridge (`window.corviHost`). */
  readonly init?: () => void;
};

/** Build the test page: the UI with its stub terminal, and the UI's stylesheet. */
export const buildPage = async (out: string): Promise<void> => {
  for (const [entry, naming] of [
    [fileURLToPath(new URL("./main.tsx", import.meta.url)), "page.js"],
    [fileURLToPath(new URL("../../src/app-root/styles.css", import.meta.url)), "page.css"],
  ] as const) {
    const built = await Bun.build({
      entrypoints: [entry],
      outdir: out,
      target: "browser",
      naming,
      // The stylesheet's fonts are the app's files to serve; the page renders without them.
      external: ["/fonts/*"],
    });
    if (!built.success) throw new AggregateError(built.logs, `the test page did not build (${entry})`);
  }
};

/** Register the file's setup and teardown, and hand back what its tests use. Call it once, at the
 * top of a test file. `label` names the file's temp dir and its failure records. */
export const usePageHarness = async (label: string): Promise<PageHarness> => {
  const usable = await browserAvailable();
  let browser: Browser | undefined;
  let fake: FakeCorvi | undefined;
  let tmp: string | undefined;

  beforeAll(async () => {
    if (!usable) return;
    tmp = await testTempDir(label);
    const bundle = join(tmp, "page");
    await buildPage(bundle);
    fake = startFakeCorvi(bundle);
    browser = await launchBrowser();
  }, budget(120_000));

  afterEach(async () => {
    if (!usable) return;
    await closePages(browser, label);
    // What the fake could not answer is what a port may still be missing: printed on request,
    // since a page that reads something optional and copes with its absence is fine.
    if (process.env.CORVI_FAKE_UNANSWERED && fake !== undefined && fake.unanswered.length > 0)
      console.error(`${label}: the fake had no answer for ${[...new Set(fake.unanswered)].join(", ")}`);
    fake?.reset();
  });

  afterAll(async () => {
    if (!usable) return;
    await browser?.close();
    await fake?.stop();
    if (tmp !== undefined) await rm(tmp, { recursive: true, force: true });
  }, budget(60_000));

  const started = (): FakeCorvi => {
    if (fake === undefined)
      throw new Error("the page harness is not started (no browser, or before beforeAll)");
    return fake;
  };

  return {
    usable,
    fake: started,
    open: async (path, overrides = {}, options = {}) => {
      started().override(overrides);
      const page = watchPage(await browser!.newPage({ viewport: options.viewport ?? VIEWPORT }));
      if (options.init !== undefined) await page.addInitScript(options.init);
      await page.goto(`${started().url}${path}`, { waitUntil: "domcontentloaded" });
      return page;
    },
  };
};
