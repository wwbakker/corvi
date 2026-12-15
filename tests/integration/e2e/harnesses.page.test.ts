import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser } from "playwright";
import {
  closePages,
  openBrowser,
  openFirstWindow,
  startTestServer,
  stopTestServer,
  testTempDir,
  withPage,
} from "../helpers.ts";

/** The new-terminal dialog and the change's harness choices through the page, against real
 * windows: the dialog the "+" tab opens, the change's Harness profiles dialog, and a plain shell
 * that a broken user harness never blocks. The Harness profiles page, the Settings defaults
 * section and the wizard's choice are the UI's page test
 * (`packages/ui-corvi/test/harnesses.page.test.ts`); the routes are
 * `apps/server/test/harnessProfiles.route.test.ts`. */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

const source = [
  "---",
  "label: Review environment",
  "basedOnHarnessProfile: pi-bare",
  "---",
  "notes",
  "",
].join("\n");
const CHANGE = "PAGE-harnesses";
const BROKEN = "PAGE-broken-harness";

beforeAll(async () => {
  tmp = await testTempDir("harnesses-page");
  // pi on the PATH the server's panes get, as on a machine that has it: a profile on a harness that
  // is not installed is not offered, and whether this machine has pi is not these tests'. Only
  // shells are started here.
  const bin = join(tmp, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "pi"), "#!/bin/sh\n", { mode: 0o755 });
  ({ server, url } = await startTestServer(tmp, { env: { PATH: `${bin}:${process.env.PATH ?? ""}` } }));
  const written = await fetch(`${url}/api/files/create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      root: { _tag: "workspace", workspace: "default" },
      file: "harnesses/review-env.harness.md",
      content: source,
    }),
  });
  expect(written.status).toBe(200);
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: CHANGE, title: "Harness profile page", state: "Ideation" }),
  });
  expect(created.status).toBe(201);
  const broken = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: BROKEN, title: "Broken harness", state: "Ideation" }),
  });
  expect(broken.status).toBe(201);
  const patched = await fetch(`${url}/api/changes/${BROKEN}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userHarnessProfile: "workspace:gone" }),
  });
  expect(patched.status).toBe(200);
}, 60_000);

afterAll(async () => {
  await closePages(browser, "harnesses");
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test.skipIf(!usable)(
  "the new-terminal dialog opens from the + tab, and the change's harness choices are a dialog",
  async () => {
    await withPage(browser, async (page) => {
      await page.goto(`${url}/changes/${CHANGE}/terminals`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".window-tabs");
      // The first shell is opened, so the dialog defaults to its directory — a real location, not
      // the ambiguous "change root" the old dialog used for both kinds.
      await openFirstWindow(page);
      // Both change selectors live in the Actions → Harnesses… dialog, not the title row.
      expect(await page.getByLabel("change user harness").isVisible()).toBe(false);
      await page.locator(".change-bar button.actions").click();
      await page.locator(".change-bar .menu-items button", { hasText: "Harness profiles…" }).click();
      await page.waitForSelector(".harness-choice-dialog[open]");
      expect(await page.getByLabel("change user harness").isVisible()).toBe(true);
      expect(await page.getByLabel("subagent harness").isVisible()).toBe(true);
      expect(await page.locator(".harness-choice-dialog").textContent()).toContain("Default");
      // One top-right control, and no stray text after it.
      expect((await page.locator(".harness-choice-dialog > header").textContent())?.trim()).toBe(
        "Harness profiles×",
      );
      await page.keyboard.press("Escape");
      await page.waitForSelector(".harness-choice-dialog[open]", { state: "detached" });
      await page.locator(".window-tab.new").click();
      await page.waitForSelector(".new-terminal-dialog[open]");
      expect((await page.locator(".new-terminal-dialog > header").textContent())?.trim()).toBe(
        "New terminalCancel",
      );
      const directory = page.getByLabel("terminal directory");
      expect(await directory.inputValue()).toBe("current");
      const directoryOptions = await directory.locator("option").allTextContents();
      expect(directoryOptions.some((text) => text.startsWith("Current pane ("))).toBe(true);
      expect(directoryOptions).toContain("Change root");
      // The harness choice is meaningless for a shell, and the dialog says so by disabling it.
      expect(await page.getByLabel("terminal harness profile").isDisabled()).toBe(true);
      await page.getByRole("radio", { name: /Harness profile/ }).click();
      expect(await page.getByLabel("terminal harness profile").isDisabled()).toBe(false);
      await page.getByRole("radio", { name: /Shell/ }).click();
      expect(await page.getByLabel("terminal harness profile").isDisabled()).toBe(true);
      await directory.selectOption("change");
      await page.getByRole("radio", { name: /Harness profile/ }).click();
      const harnessSelect = page.getByLabel("terminal harness profile");
      await harnessSelect.selectOption("workspace:harnesses/review-env");
      // Starting a shell still persists the harness choice; choices are remembered across opens.
      await page.keyboard.press("1");
      await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
      await page.waitForSelector('.window-tab[data-window-index="1"]', { timeout: 20_000 });
      await page.locator(".window-tab.new").click();
      await page.waitForSelector(".new-terminal-dialog[open]");
      expect(await page.getByLabel("terminal directory").inputValue()).toBe("change");
      await page.getByRole("radio", { name: /Harness profile/ }).click();
      expect(await page.getByLabel("terminal harness profile").inputValue()).toBe(
        "workspace:harnesses/review-env",
      );
      await page.getByLabel("terminal harness profile").selectOption("");
      await page.keyboard.press("1");
      await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
      await page.locator(".window-tab.new").click();
      await page.waitForSelector(".new-terminal-dialog[open]");
      await page.getByRole("radio", { name: /Harness profile/ }).click();
      expect(await page.getByLabel("terminal harness profile").inputValue()).toBe("");
      await page.keyboard.press("Escape");
      await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
      // The tooltip no longer names the retired chord.
      const plus = page.locator(".window-tab.new");
      expect(await plus.getAttribute("title")).toBe("new terminal");
    });
  },
  60_000,
);

test.skipIf(!usable)(
  "a broken user harness never blocks a plain shell",
  async () => {
    await withPage(browser, async (page) => {
      await page.goto(`${url}/changes/${BROKEN}/terminals`, { waitUntil: "domcontentloaded" });
      // The first shell opens without the harness environment; the failure is reported in the
      // pane/log, not as a 400 that takes the terminal page down.
      await openFirstWindow(page);
      expect(await page.locator(".terminal-screen").count()).toBeGreaterThan(0);
    });
  },
  60_000,
);
