/**
 * A test file with a test that hangs past its timeout between two that pass, run by
 * `../browserTimeout.test.ts` in a `bun test` of its own. `FIXTURE_BROWSER` says which browser it
 * uses: `file` (`launchFileBrowser`) or `plain` (`launchBrowser`).
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { closePages, launchBrowser, launchFileBrowser, type FileBrowser } from "@corvi/test-support/browser";

let browser: FileBrowser;

beforeAll(async () => {
  browser = await (process.env.FIXTURE_BROWSER === "file" ? launchFileBrowser() : launchBrowser());
}, 60_000);

afterEach(() => closePages(browser, "timeout-fixture"));

afterAll(() => browser.close());

const opensAPage = async (): Promise<void> => {
  const page = await browser.newPage();
  expect(await page.title()).toBe("");
};

test("before", opensAPage, 30_000);
test("hangs", async () => {
  const page = await browser.newPage();
  await page.waitForSelector("#never");
}, 1_000);
test("after", opensAPage, 30_000);
test("last", opensAPage, 30_000);
