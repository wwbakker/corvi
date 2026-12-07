/**
 * One picture of one surface against the page tests' fake API: `bun run shot:fake`.
 *
 *   bun run shot:fake /changes/demo/dashboard
 *   bun run shot:fake /changes/demo/dashboard --click '.card .edit' --answers repos.ts
 *   CORVI_HEADED=1 bun run shot:fake / --viewport 900x700 --out /tmp/home.png
 *
 * What this file is: the cheap visual check of a UI change while iterating. It builds the
 * ui-corvi test page (`packages/ui-corvi/test/page/`: the whole UI with a stub in its terminal
 * slot), serves it from the same fake the page tests use, opens the route in Chromium, clicks
 * the given selectors in order, and writes one PNG — the open dialog when one is open, otherwise
 * the viewport, or the element `--element` names. It needs no running instance and no change in
 * any state: the fake answers as a fresh install with one change, `demo` (`test/page/answers.ts`).
 *
 * `--answers` adds what a surface needs on top of those defaults, as a page test would: a `.json`
 * file is a map of GET path to body, a `.ts` or `.js` module default-exports the fake's overrides
 * (`FakeOverrides`, whose `handle` can answer by query string). A request the fake had no answer
 * for is listed on stderr and the picture is still written: the list is what to add.
 *
 * What it is not: the live walk (`bun run shot`, the instance's own data) or the comparison
 * (`bun run screens`). These are pictures of stub data, with the stub terminal and the fallback
 * fonts the page tests have (`/fonts/` is not served).
 */
import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { errors, type Browser, type Page } from "playwright";
import {
  browserAvailable,
  launchBrowser,
  settleLayout,
  VIEWPORT,
  watchPage,
} from "@corvi/test-support/browser";
import { testTempDir } from "@corvi/test-support/temp";
import { buildPage } from "../../packages/ui-corvi/test/page/harness.ts";
import {
  startFakeCorvi,
  type FakeCorvi,
  type FakeOverrides,
} from "../../packages/ui-corvi/test/page/server.ts";
import { cleanupOnce, installSignalCleanup } from "../run-lifecycle.ts";
import { parseShotFakeArgs, SHOT_FAKE_USAGE, shotFakeSlug, type ShotFakeArgs } from "./shot-fake-args.ts";

/** How long a clicked or captured selector may take to show up. */
const APPEAR_MS = 10_000;

/** A selector that never showed up, or showed up and could not be clicked in time: the
 * run fails, with a picture of what was there instead. */
class NotFound extends Error {}

/** The fake's overrides from `--answers`: a `.json` map of GET path to body, or a module's default
 * export. */
const loadOverrides = async (file: string | undefined): Promise<FakeOverrides> => {
  if (file === undefined) return {};
  const path = resolve(file);
  if (extname(path) === ".json") return { answers: (await Bun.file(path).json()) as Record<string, unknown> };
  const module = (await import(path)) as { default?: FakeOverrides };
  if (module.default === undefined) throw new Error(`${file} has no default export of the fake's overrides`);
  return module.default;
};

/** Settle the page, but a page that keeps moving is still worth a picture: say so and go on. */
const settle = async (page: Page): Promise<void> => {
  try {
    await settleLayout(page);
  } catch {
    console.warn("shot:fake: the page did not settle; capturing it as it is");
  }
};

const appeared = async (page: Page, selector: string, what: string): Promise<void> => {
  try {
    await page.locator(selector).first().waitFor({ state: "visible", timeout: APPEAR_MS });
  } catch {
    throw new NotFound(`${what} ${selector} did not appear within ${APPEAR_MS / 1000}s`);
  }
};

/** Capture what the arguments ask for, into `out`. */
const capture = async (page: Page, args: ShotFakeArgs, out: string): Promise<void> => {
  for (const selector of args.clicks) {
    await appeared(page, selector, "--click");
    try {
      await page.locator(selector).first().click({ timeout: APPEAR_MS });
    } catch (error) {
      // Visible but covered, or moving: Playwright waits for it to take the click, then gives up.
      if (!(error instanceof errors.TimeoutError)) throw error;
      throw new NotFound(`--click ${selector} appeared but could not be clicked within ${APPEAR_MS / 1000}s`);
    }
    await settle(page);
  }
  if (args.element !== undefined) {
    await appeared(page, args.element, "--element");
    await page.locator(args.element).first().screenshot({ path: out, animations: "disabled" });
    return;
  }
  const dialog = page.locator("dialog[open]");
  if ((await dialog.count()) > 0) {
    await dialog.last().screenshot({ path: out, animations: "disabled" });
    return;
  }
  await page.screenshot({ path: out, animations: "disabled" });
};

const main = async (): Promise<void> => {
  const parsed = parseShotFakeArgs(process.argv.slice(2));
  if ("error" in parsed) {
    console.error(`shot:fake: ${parsed.error}\n${SHOT_FAKE_USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (!(await browserAvailable())) {
    console.error("shot:fake: Playwright's Chromium is not installed; run `bun run setup`");
    process.exitCode = 1;
    return;
  }
  const overrides = await loadOverrides(parsed.answers);
  const out = resolve(parsed.out ?? join("shots", "fake", `${shotFakeSlug(parsed)}.png`));
  await mkdir(dirname(out), { recursive: true });

  let tmp: string | undefined;
  let fake: FakeCorvi | undefined;
  let browser: Browser | undefined;
  const cleanUp = cleanupOnce(async (): Promise<void> => {
    // Each step on its own: one that fails must not leave the others' resources behind.
    await browser?.close().catch(() => undefined);
    await fake
      ?.stop()
      .catch((error: unknown) => console.error(`shot:fake: stopping the fake: ${String(error)}`));
    if (tmp !== undefined) await rm(tmp, { recursive: true, force: true });
  });
  installSignalCleanup(cleanUp, () => undefined);
  try {
    tmp = await testTempDir("shot-fake");
    const bundle = join(tmp, "page");
    await buildPage(bundle);
    fake = startFakeCorvi(bundle);
    fake.override(overrides);
    browser = await launchBrowser();
    const page = watchPage(await browser.newPage({ viewport: parsed.viewport ?? VIEWPORT }));
    await page.goto(`${fake.url}${parsed.route}`, { waitUntil: "domcontentloaded" });
    await settle(page);
    try {
      await capture(page, parsed, out);
      console.log(out);
    } catch (error) {
      if (!(error instanceof NotFound)) throw error;
      const failed = join(dirname(out), `${basename(out, extname(out))}-failed.png`);
      await page.screenshot({ path: failed });
      console.error(`shot:fake: ${error.message}; the page as it was: ${failed}`);
      process.exitCode = 1;
    }
    const unanswered = [...new Set(fake.unanswered)];
    if (unanswered.length > 0)
      console.warn(
        `shot:fake: the fake had no answer for ${unanswered.join(", ")} — answer it with --answers`,
      );
  } finally {
    await cleanUp();
  }
};

await main().catch((error: unknown) => {
  console.error(`shot:fake: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
