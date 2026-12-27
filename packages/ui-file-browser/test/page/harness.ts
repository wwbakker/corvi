/**
 * The setup the browser's page tests share: the test page (`main.tsx` and `page.css`) built once
 * per file and served from memory, and a browser. Nothing else runs: the page holds its own files
 * in memory providers, so there is no server behind it and nothing to reset between tests but the
 * page itself.
 *
 * Skipped where the browser is missing: `usable` is false and nothing is built or started.
 */
import { afterAll, afterEach, beforeAll } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import {
  browserAvailable,
  closePages,
  launchFileBrowser,
  watchPage,
  type FileBrowser,
} from "@corvi/test-support/browser";
import { testTempDir } from "@corvi/test-support/temp";

export type PageHarness = {
  readonly usable: boolean;
  /** A fresh test page, with the query given (`?mode=directories`). */
  readonly open: (query?: string) => Promise<Page>;
};

const HTML = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><link rel="stylesheet" href="/page.css" /></head>
  <body><div id="root"></div><script type="module" src="/page.js"></script></body>
</html>
`;

const buildPage = async (out: string): Promise<void> => {
  for (const [entry, naming] of [
    ["main.tsx", "page.js"],
    ["page.css", "page.css"],
  ] as const) {
    const built = await Bun.build({
      entrypoints: [fileURLToPath(new URL(`./${entry}`, import.meta.url))],
      outdir: out,
      target: "browser",
      naming,
      // React's development build, whose warnings and StrictMode checks the tests rely on.
      development: true,
    });
    if (!built.success) throw new AggregateError(built.logs, `the test page did not build (${entry})`);
  }
};

/** Register the file's setup and teardown. Call it once, at the top of a test file. */
export const usePageHarness = async (label: string): Promise<PageHarness> => {
  const usable = await browserAvailable();
  let browser: FileBrowser | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let tmp: string | undefined;

  beforeAll(async () => {
    if (!usable) return;
    tmp = await testTempDir(label);
    const bundle = join(tmp, "page");
    await buildPage(bundle);
    const script = await readFile(join(bundle, "page.js"));
    const sheet = await readFile(join(bundle, "page.css"));
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => {
        const path = new URL(request.url).pathname;
        if (path === "/page.js")
          return new Response(script, { headers: { "content-type": "text/javascript" } });
        if (path === "/page.css") return new Response(sheet, { headers: { "content-type": "text/css" } });
        if (path === "/") return new Response(HTML, { headers: { "content-type": "text/html" } });
        return new Response("not found", { status: 404 });
      },
    });
    browser = await launchFileBrowser();
  }, 120_000);

  afterEach(async () => {
    if (usable) await closePages(browser, label);
  });

  afterAll(async () => {
    if (!usable) return;
    await browser?.close();
    await server?.stop(true);
    if (tmp !== undefined) await rm(tmp, { recursive: true, force: true });
  }, 60_000);

  return {
    usable,
    open: async (query = "") => {
      if (browser === undefined || server === undefined) throw new Error("the page harness is not started");
      const page = watchPage(await browser.newPage({ viewport: { width: 900, height: 760 } }));
      await page.goto(`http://127.0.0.1:${server.port}/${query}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('[role="tree"] [role="treeitem"]');
      return page;
    },
  };
};
