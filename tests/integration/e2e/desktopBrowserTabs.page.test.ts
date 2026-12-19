import { test, expect, beforeAll, afterAll } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { _electron, type ElectronApplication, type Page } from "playwright";
import { buildApp } from "@corvi/desktop/build";
import { electronBinaryVersion, electronPackageVersion, installedElectron } from "@corvi/desktop/binary";
import { env } from "@corvi/configuration/node";
import type { BrowserOpenedDto, BrowserReadResultDto, ChangeBrowserTabsDto } from "@corvi/contracts/browser";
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
 * Then the keyboard and agents: the leader chord pressed in the guest opens the page's leader mode,
 * whose keys are then the page's, and closing it gives the guest its keyboard back; an agent reads
 * a tab's text and a screenshot (out of sight too, and a tab never shown, and on a private address),
 * and a page framing one off this machine and its network is refused.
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
          `<button id="pop" onclick="window.open('/popup')">popup</button>` +
          `<input id="field" aria-label="field">`,
      );
    }
    if (path === "/framing") {
      const inner = new URL(request.url).searchParams.get("src") ?? "about:blank";
      return html(`<title>Framing</title><p>framing</p><iframe src="${inner}"></iframe>`);
    }
    return html(`<title>Elsewhere</title><p>${path}</p>`);
  },
});
const siteUrl = `http://127.0.0.1:${site.port}/`;

/** The same kind of page on every address of this machine, to reach it off the loopback; and that
 * address, when the machine has one, and whether it is a private one (10.x, 172.16–31.x, 192.168.x)
 * an agent may read. */
const lan = Bun.serve({
  port: 0,
  hostname: "0.0.0.0",
  fetch: () =>
    new Response("<!doctype html><title>Signed in</title><p>private</p>", {
      headers: { "content-type": "text/html" },
    }),
});
const lanAddress = Object.values(networkInterfaces())
  .flat()
  .find((one) => one !== undefined && one.family === "IPv4" && !one.internal)?.address;
const lanPrivate =
  lanAddress !== undefined && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lanAddress);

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
  await requireFreshWebBundle();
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
  lan.stop(true);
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

/** Press Ctrl+Space in the guest as a person would: through the window's own input, which the main
 * process sees (`before-input-event`). Playwright's keys go to the page over the debugging protocol,
 * past that. */
const leaderInGuest = (): Promise<void> =>
  app!.evaluate(({ webContents }) => {
    const guest = webContents.getAllWebContents().find((one) => one.getType() === "webview");
    if (guest === undefined) throw new Error("no browser tab's guest");
    guest.sendInputEvent({ type: "keyDown", keyCode: "Space", modifiers: ["control"] });
    guest.sendInputEvent({ type: "keyUp", keyCode: "Space", modifiers: ["control"] });
  });

/** What an agent's read of a tab answers: as `corvi browser text` / `screenshot` asks it. */
const readTab = async (
  tab: string,
  kind: "screenshot" | "text",
): Promise<{ readonly status: number; readonly body: BrowserReadResultDto & { error?: string } }> => {
  const response = await fetch(`${url}/api/changes/${CHANGE_ID}/browser/${tab}/read`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind }),
  });
  return {
    status: response.status,
    body: (await response.json()) as BrowserReadResultDto & { error?: string },
  };
};

const openTab = async (address: string): Promise<string> => {
  const response = await fetch(`${url}/api/changes/${CHANGE_ID}/browser`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: address }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as BrowserOpenedDto).tab.id;
};

test.skipIf(!usable)(
  "the leader chord works inside a tab, and an agent reads a tab on this machine or its network, and no other",
  async () => {
    // The first test left the window on the change, its tab showing the site's second page.
    const page = await app!.firstWindow();
    const guest = await guestPage();
    const field = guest.locator("#field");
    await field.click();
    await until(() => page.evaluate(() => document.activeElement?.localName), "webview");

    // Ctrl+Space in the guest is the page's: the keycaps come up, and the keyboard is the page's.
    await leaderInGuest();
    await page.locator(".leader-layer").waitFor();
    await until(() => page.evaluate(() => document.activeElement?.localName), "body");
    // A key the mode has nothing for is still the mode's: taken, and never the guest's.
    await page.keyboard.press("1");
    expect(await field.inputValue()).toBe("");
    expect(await page.locator(".leader-layer").count()).toBe(1);
    // Escape leaves the mode, and the guest has the keyboard again where it was.
    await page.keyboard.press("Escape");
    await until(() => page.locator(".leader-layer").count(), 0);
    await until(() => page.evaluate(() => document.activeElement?.localName), "webview");
    await guest.keyboard.type("ok");
    expect(await field.inputValue()).toBe("ok");

    // A letter acts on its control (H opens the change's actions menu, which the mode numbers), and
    // the chord again, now pressed on the page that has the keyboard, leaves the mode and closes the
    // menu, with the guest's keyboard back too.
    await leaderInGuest();
    await page.locator(".leader-layer").waitFor();
    await page.keyboard.press("h");
    await page.locator("[data-leader-menu]").waitFor();
    await page.locator(".leader-key.number").first().waitFor();
    await page.keyboard.press("Control+Space");
    await until(() => page.locator(".leader-layer").count(), 0);
    await until(() => page.locator("[data-leader-menu]").count(), 0);
    await until(() => page.evaluate(() => document.activeElement?.localName), "webview");
    await guest.keyboard.type("!");
    expect(await field.inputValue()).toBe("ok!");

    const shown = (await (
      await fetch(`${url}/api/changes/${CHANGE_ID}/browser`)
    ).json()) as ChangeBrowserTabsDto;
    const tab = shown.tabs[0]!.id;

    // The page's text, as the agent reads it.
    const text = await readTab(tab, "text");
    expect(text.status).toBe(200);
    expect(text.body).toMatchObject({ kind: "text", url: `${siteUrl}second`, title: "Second page" });
    expect(text.body.kind === "text" && text.body.text).toContain("second");

    // A screenshot while the tab shows, and while a terminal window is in its place.
    const shot = async (): Promise<number> => {
      const read = await readTab(tab, "screenshot");
      expect(read.status).toBe(200);
      if (read.body.kind !== "screenshot") throw new Error(JSON.stringify(read.body));
      return statSync(read.body.path).size;
    };
    expect(await shot()).toBeGreaterThan(100);
    await page.locator(".change-tabs [data-window-index]").first().click();
    await until(() => page.locator(".terminal-host").isVisible(), true);
    expect(await shot()).toBeGreaterThan(100);

    // A tab an agent opened and nobody looked at yet: the read loads it out of sight.
    const unseen = await openTab(`${siteUrl}fresh`);
    const fresh = await readTab(unseen, "text");
    expect(fresh.status).toBe(200);
    expect(fresh.body.kind === "text" && fresh.body.text).toContain("/fresh");
    expect(await page.locator(".terminal-host").isVisible()).toBe(true);

    // Its screenshot while another browser tab shows over it: out of sight, in a host that is not.
    await page.locator(`.window-tab[data-browser-id="${tab}"]`).click();
    await until(() => page.locator(".terminal-host").isHidden(), true);
    const behind = await readTab(unseen, "screenshot");
    expect(behind.status).toBe(200);
    if (behind.body.kind !== "screenshot") throw new Error(JSON.stringify(behind.body));
    expect(statSync(behind.body.path).size).toBeGreaterThan(100);

    // A page on this machine's other address is read when that address is a private one, and
    // refused when it is not. (A machine with no address but its loopback has nothing to try; the
    // rule itself is apps/desktop/test/desktopWebview.test.ts's.)
    if (lanAddress !== undefined) {
      const away = await openTab(`http://${lanAddress}:${lan.port}/`);
      const lanRead = await readTab(away, "text");
      if (lanPrivate) {
        expect(lanRead.status).toBe(200);
        expect(lanRead.body.kind === "text" && lanRead.body.text).toContain("private");
      } else {
        expect(lanRead.status).toBe(400);
        expect(lanRead.body.error).toContain("is not a page on this machine or its private network");
      }
    }
    // Nor is a local page that frames anything else read: its screenshot would show the frame.
    const inner = "data:text/html,<p>elsewhere</p>";
    const framing = await openTab(`${siteUrl}framing?src=${encodeURIComponent(inner)}`);
    // The frame may come in after the page: asked until it is there and the read refused.
    await until(async () => (await readTab(framing, "screenshot")).status, 400);
    const framed = await readTab(framing, "screenshot");
    expect(framed.body.error).toContain("frames data:text/html");
  },
  180_000,
);
