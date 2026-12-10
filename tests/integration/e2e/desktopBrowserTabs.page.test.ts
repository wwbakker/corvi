import { test, expect, beforeAll, afterAll } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { _electron, type ElectronApplication, type Page } from "playwright";
import { buildApp } from "@corvi/desktop/build";
import { electronBinaryVersion, electronPackageVersion, installedElectron } from "@corvi/desktop/binary";
import { env } from "@corvi/configuration/node";
import type { BrowserOpenedDto, ChangeBrowserTabsDto } from "@corvi/contracts/browser";
import { until } from "@corvi/test-support/wait";
import {
  openFirstWindow,
  requireFreshWebBundle,
  startTestServer,
  stopTestServer,
  testRun,
  testTempDir,
} from "../helpers.ts";

/**
 * A change's browser tab in the app's own window: the Electron `<webview>` path, which the page tests
 * cannot reach (they frame the page in an iframe; packages/ui-corvi/test/browserTabs.page.test.ts).
 *
 * The app is this checkout's Electron main and preload, built on the spot, on an isolated server
 * (`CORVI_PORT` pins it, so the window starts no server of its own) and in a profile of its own
 * (`XDG_CONFIG_HOME`): never the installed app. It runs in an X server the test starts and owns, so
 * no window appears on a real desktop; where there is no `Xvfb` it skips. A missing Electron binary
 * fails instead: this is the only check of the webview path.
 *
 * What it pins, in the order a person would meet it: the guest keeps its page (not loaded again)
 * across a switch to a terminal window and across a maximized view, both of which hide it with
 * `visibility` and never `display: none`; the address and the tab's title follow the guest's own
 * navigation, and the server keeps them; a popup goes to the system's browser (a stub `xdg-open`
 * here, which records the address); and the right-click menu is the guest's, with its link entry.
 */
const CHANGE_ID = "WEBVIEW-1";

const xvfb = process.platform === "linux" ? Bun.which("Xvfb") : null;
const usable = xvfb !== null;

/** This checkout's Electron binary, or why there is none: a failure, not a skip (see above). */
const electronBinary = (): string => {
  const electron = installedElectron();
  if (electron === undefined) throw new Error("the electron package is not installed — run `bun install`");
  if (!existsSync(electron.binary))
    throw new Error(
      `the Electron binary is missing at ${electron.binary} — run \`bun run electron:install\``,
    );
  const binary = electronBinaryVersion(electron);
  const expected = electronPackageVersion(electron);
  if (binary !== expected)
    throw new Error(
      `the Electron binary is ${binary ?? "of unknown version"} but the electron package is ` +
        `${expected ?? "of unknown version"} — run \`bun run electron:install\``,
    );
  return electron.binary;
};

/** The site the tab shows: it counts the loads of its first page, and its pages link on, open a
 * popup, and carry titles of their own. */
let siteHits = 0;
const site = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const path = new URL(request.url).pathname;
    const html = (body: string): Response =>
      new Response(`<!doctype html>${body}`, { headers: { "content-type": "text/html" } });
    if (path === "/") {
      siteHits += 1;
      return html(
        `<title>First page</title><h1>first</h1>` +
          `<a id="next" href="/second" style="display:block;padding:20px">next</a>`,
      );
    }
    if (path === "/second") {
      return html(
        `<title>Second page</title><h1>second</h1>` +
          `<a id="away" href="/third" style="display:block;padding:20px">away</a>` +
          `<button id="pop" onclick="window.open('/popup')">popup</button>`,
      );
    }
    return html(`<title>Elsewhere</title><p>${path}</p>`);
  },
});
const siteUrl = `http://127.0.0.1:${site.port}/`;

let tmp: string | undefined;
let url: string;
let server: ReturnType<typeof Bun.spawn> | undefined;
/** The X server the test owns, and its exit: awaited, not listened for, so a server that already
 * died (by a signal too) is not waited on forever. */
let display: { readonly child: ChildProcess; readonly exited: Promise<void> } | undefined;
let app: ElectronApplication | undefined;
/** Where the stub `xdg-open` writes each address it is asked to open, one a line. */
let opened: string;

/** Start an X server of the test's own, and say which display it took. The number is picked
 * here, never left to Xvfb: asked to choose, it can name a display the desktop already holds (an
 * XWayland `:0` with no lock file) and exit, and the window would then open on the real desktop.
 * `-displayfd` says when it is ready; `-terminate` ends it when its last client goes, should the
 * teardown never run. */
const startDisplay = async (): Promise<string> => {
  for (let number = 90 + (process.pid % 50); number < 400; number++) {
    if (existsSync(`/tmp/.X${number}-lock`) || existsSync(`/tmp/.X11-unix/X${number}`)) continue;
    const child = spawn(
      xvfb!,
      [`:${number}`, "-displayfd", "3", "-terminate", "-nolisten", "tcp", "-screen", "0", "1280x900x24"],
      { stdio: ["ignore", "ignore", "ignore", "pipe"] },
    );
    const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
    const ready = await Promise.race([
      new Promise<boolean>((resolveReady) =>
        (child.stdio[3] as Readable).once("data", () => resolveReady(true)),
      ),
      exited.then(() => false),
    ]);
    if (ready && child.exitCode === null && child.signalCode === null) {
      display = { child, exited };
      return `:${number}`;
    }
  }
  throw new Error("no free X display for Xvfb between :90 and :399");
};

/** The environment the window runs in: the test's display and nothing of the desktop's (a Wayland
 * hint would send Electron past the X server), the test server, a profile under the test's temp dir,
 * and an `xdg-open` that only records. */
const windowEnv = async (root: string, displayName: string): Promise<Record<string, string>> => {
  const bin = join(root, "bin");
  await mkdir(bin, { recursive: true });
  opened = join(root, "opened.txt");
  await writeFile(opened, "");
  const stub = join(bin, "xdg-open");
  await writeFile(stub, `#!/bin/sh\nprintf '%s\\n' "$1" >> ${JSON.stringify(opened)}\n`);
  await chmod(stub, 0o755);
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        !["WAYLAND_DISPLAY", "ELECTRON_OZONE_PLATFORM_HINT", "OZONE_PLATFORM"].includes(entry[0]),
    ),
  );
  return {
    ...inherited,
    DISPLAY: displayName,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
    [env("PORT")]: new URL(url).port,
  };
};

beforeAll(async () => {
  if (!usable) return;
  const electron = electronBinary();
  requireFreshWebBundle();
  const root = await testTempDir("desktop-browser-tabs");
  tmp = root;
  ({ server, url } = await startTestServer(root));
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: CHANGE_ID, title: "Webview", state: "Ideation", plan: "# The plan\n" }),
  });
  expect(created.status).toBe(201);
  const started = await fetch(`${url}/api/changes/${CHANGE_ID}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: "Implementation" }),
  });
  expect(started.status).toBe(200);

  const appDir = join(root, "app");
  await buildApp(appDir, resolve("."));
  const displayName = await startDisplay();
  app = await _electron.launch({
    executablePath: electron,
    // The run's token marks the window as the test's, for `bun run test:clean`.
    args: ["--ozone-platform=x11", appDir, `--corvi-test-run=${testRun()}`],
    env: await windowEnv(root, displayName),
  });
}, 180_000);

// Each step stops only what was started: a skipped file (no Xvfb) or a setup that failed part way
// started less, and its teardown must not fail on what is not there.
afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (display !== undefined) {
    display.child.kill();
    await display.exited;
  }
  site.stop(true);
  if (tmp === undefined) return;
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

/** The guest showing the site, once it has attached: Playwright lists a webview's page with the
 * window's. */
const guestPage = async (): Promise<Page> => {
  await until(async () => app!.windows().some((page) => page.url().startsWith(siteUrl)), true);
  return app!.windows().find((page) => page.url().startsWith(siteUrl))!;
};

/** What the window's `<webview>` looks like from the page: laid out (a webview under `display:
 * none` drops its surface), and how big. */
const webviewBox = (page: Page): Promise<{ display: string; width: number; height: number }> =>
  page.locator("webview.browser-frame").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { display: getComputedStyle(element).display, width: box.width, height: box.height };
  });

const kept = (guest: Page): Promise<unknown> =>
  guest.evaluate(() => (window as unknown as { kept?: number }).kept);

const openedAddresses = (): string[] => readFileSync(opened, "utf8").split("\n").filter(Boolean);

test.skipIf(!usable)(
  "a browser tab's webview keeps its page, follows its navigation, and hands popups and menus to the system",
  async () => {
    const page = await app!.firstWindow();
    // The window shows "Starting Corvi…" until the server answers; then the app's page.
    await page.waitForSelector(".sidebar", { timeout: 30_000 });
    expect(
      await page.evaluate(() => (window as { corviHost?: { webview?: boolean } }).corviHost?.webview),
    ).toBe(true);
    await page.goto(`${url}/changes/${CHANGE_ID}/terminals`, { waitUntil: "domcontentloaded" });
    await openFirstWindow(page);

    // A tab opened the way an agent opens one: it lands in the row, and the person picks it.
    const response = await fetch(`${url}/api/changes/${CHANGE_ID}/browser`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: siteUrl }),
    });
    expect(response.status).toBe(201);
    const { tab } = (await response.json()) as BrowserOpenedDto;
    const browserTab = page.locator(`.window-tab[data-browser-id="${tab.id}"]`);
    await browserTab.click();

    const guest = await guestPage();
    await guest.locator("h1", { hasText: "first" }).waitFor();
    await guest.evaluate(() => ((window as unknown as { kept: number }).kept = 1));
    expect(siteHits).toBe(1);

    // A terminal window takes the place: the page stays, laid out out of sight.
    await page.locator(".change-tabs [data-window-index]").first().click();
    await until(() => page.locator(".terminal-host").isVisible(), true);
    expect(await page.locator(".browser-host.offstage").count()).toBe(1);
    const offstage = await webviewBox(page);
    expect(offstage.display).not.toBe("none");
    expect(offstage.width).toBeGreaterThan(0);
    expect(offstage.height).toBeGreaterThan(0);
    await browserTab.click();
    await until(() => page.locator(".terminal-host").isHidden(), true);
    expect(await kept(guest)).toBe(1);
    expect(siteHits).toBe(1);

    // A maximized view takes the whole page: the terminal's side is hidden, the page in it is not
    // put through display: none.
    await page.locator(".tool-tab", { hasText: "Plan" }).click();
    await page.getByRole("button", { name: "Maximize Plan" }).click();
    await until(async () => (await page.locator(".change-main").getAttribute("hidden")) !== null, true);
    const underView = await webviewBox(page);
    expect(underView.display).not.toBe("none");
    expect(underView.width).toBeGreaterThan(0);
    expect(underView.height).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Restore Plan" }).click();
    await page.getByRole("button", { name: "Hide Plan" }).click();
    await until(async () => (await page.locator(".change-main").getAttribute("hidden")) === null, true);
    expect(await kept(guest)).toBe(1);
    expect(siteHits).toBe(1);

    // The guest navigates itself: the address, the tab's name and the server's record follow.
    await guest.locator("#next").click();
    await until(() => page.getByLabel("address", { exact: true }).inputValue(), `${siteUrl}second`);
    await until(async () => (await browserTab.textContent())?.includes("Second page") ?? false, true);
    const stored = async (): Promise<string> => {
      const tabs = (await (
        await fetch(`${url}/api/changes/${CHANGE_ID}/browser`)
      ).json()) as ChangeBrowserTabsDto;
      const found = tabs.tabs.find((each) => each.id === tab.id);
      return `${found?.url} ${found?.pageTitle}`;
    };
    await until(stored, `${siteUrl}second Second page`);

    // A popup is never a window of the app's: the system's browser gets its address.
    const pages = app!.windows().length;
    await guest.locator("#pop").click();
    await until(async () => openedAddresses().includes(`${siteUrl}popup`), true);
    expect(app!.windows().length).toBe(pages);

    // The right-click menu is the guest's own. Its template is recorded, and never shown: a native
    // menu left open would hold the X server's pointer.
    await app!.evaluate(({ Menu }) => {
      const store = globalThis as unknown as { menus: Electron.MenuItemConstructorOptions[][] };
      store.menus = [];
      Menu.buildFromTemplate = ((template: Electron.MenuItemConstructorOptions[]) => {
        store.menus.push(template);
        return { popup: () => undefined } as unknown as Electron.Menu;
      }) as typeof Menu.buildFromTemplate;
    });
    await guest.locator("#away").click({ button: "right" });
    const labels = async (): Promise<string> =>
      app!.evaluate(() => {
        const store = globalThis as unknown as { menus: Electron.MenuItemConstructorOptions[][] };
        return (store.menus.at(-1) ?? []).map((item) => item.label ?? item.role ?? item.type).join(",");
      });
    await until(async () => (await labels()) !== "", true);
    expect((await labels()).split(",")).toEqual(
      expect.arrayContaining(["Open link in browser", "Back", "Reload"]),
    );
    await app!.evaluate(() => {
      const store = globalThis as unknown as { menus: Electron.MenuItemConstructorOptions[][] };
      const item = store.menus.at(-1)!.find((each) => each.label === "Open link in browser")!;
      (item.click as () => void)();
    });
    await until(async () => openedAddresses().includes(`${siteUrl}third`), true);
    // The guest itself stayed where it was: the menu only offered the link.
    expect(guest.url()).toBe(`${siteUrl}second`);
    // And the system's browser was asked for those two addresses, nothing else.
    expect(openedAddresses()).toEqual([`${siteUrl}popup`, `${siteUrl}third`]);
  },
  180_000,
);
