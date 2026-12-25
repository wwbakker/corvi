import { test, expect, beforeAll, afterAll, afterEach } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { type Browser, type Page } from "playwright";
import {
  browserAvailable,
  budget,
  checkoutsOf,
  closePages,
  launchBrowser,
  openFirstWindow,
  requireFreshWebBundle,
  runSh,
  testTempDir,
  poll,
  until,
  waitFor,
  startTestServer,
  stopTestServer,
  watchPage,
} from "../../helpers.ts";

import { ensureHost } from "@corvi/terminal-host/node/host-client";
import { hostBuildId } from "@corvi/terminal-host/node/host-identity";

/**
 * The terminal through a real browser. The pty is owned by the terminal host: the page's xterm
 * is a glass over a host session, the window strip is the server's registry, and the shells
 * outlive the server. The server runs on Node (the host does too).
 *
 * The terminal itself is a canvas, so the tests assert what a command *did* (a file) rather than
 * reading the drawn text. A command is typed only once the pane's socket is attached: the pty is
 * alive by then and buffers input until the shell reads it, so the line cannot be lost and a
 * retry cannot run it twice.
 *
 * Skipped where the browser is missing, since the rest of Corvi works without it.
 */
const fileText = (path: string): Promise<string> =>
  Bun.file(path)
    .text()
    .catch(() => "");

/** Wait until the pane's socket is attached to a live session. The pty is alive by then and
 * buffers input until the shell reads it, so a command typed afterwards cannot be lost; the wait
 * scales with machine load, so a busy machine delays the test rather than cascading it. */
const awaitAttached = (page: Page): Promise<void> =>
  page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(60_000) }).then(() => undefined);

/** The visible, attached pane has the keyboard. Clicking the screen focuses xterm's textarea; a
 * click that lands while the panes are still switching leaves the keyboard in the previous
 * window's shell, where a command typed for the new pty is silently a no-op. Retried because the
 * pane may not accept focus until its attach has finished. */
const focusVisiblePane = (page: Page): Promise<void> =>
  waitFor(
    "the visible terminal to have the keyboard",
    async () => {
      await page.locator(".terminal-screen:not([hidden])").click();
      return page.evaluate(() => {
        const screen = document.querySelector(".terminal-screen:not([hidden])");
        const active = document.activeElement;
        return screen !== null && active !== null && screen.contains(active);
      });
    },
    budget(20_000),
  );

/** Run one command and wait for its exact effect. The command is typed once, after the attach
 * gate, so no retry can run it twice. */
const runCommand = async (page: Page, command: string, file: string, want: string): Promise<void> => {
  await awaitAttached(page);
  await page.keyboard.type(`${command}\n`);
  const wrote = await poll(
    () => fileText(file),
    (text) => text === want,
    budget(60_000),
  );
  if (wrote !== want) {
    throw new Error(
      `the command never wrote ${file} with ${JSON.stringify(want)} (saw ${JSON.stringify(wrote)})`,
    );
  }
};

/** Run one command and wait for it to write anything to `file` (for output whose exact bytes vary). */
const runToFile = async (page: Page, command: string, file: string): Promise<string> => {
  await awaitAttached(page);
  await page.keyboard.type(`${command}\n`);
  const text = await poll(
    () => fileText(file),
    (written) => written.length > 0,
    budget(60_000),
  );
  if (text.length === 0) throw new Error(`the command never wrote ${file}`);
  return text;
};

/** The xterm buffer, read through the seam the pane sets on its host element: the WebGL canvas
 * has no DOM text to read, and the buffer is exactly what a snapshot is taken from. */
type BrowserTerminal = {
  buffer: {
    active: {
      length: number;
      getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
    };
  };
  options: {
    fontSize: number;
    cursorStyle?: string;
    cursorInactiveStyle?: string;
    cursorBlink?: boolean;
    theme?: { cursor?: string; background?: string; foreground?: string };
  };
  cols: number;
  rows: number;
  getSelection(): string;
  getSelectionPosition(): { start: { x: number; y: number }; end: { x: number; y: number } } | undefined;
  select(column: number, row: number, length: number): void;
  focus(): void;
  write(data: string): void;
};
const terminalText = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
    const term = element?.corviTerminal;
    if (!term) return "";
    const buffer = term.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < buffer.length; y++) lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
    return lines.join("\n");
  });
/** The grid xterm is showing: what the pty has to match for wrapping and backspace to line up. */
const terminalSize = (page: Page): Promise<{ cols: number; rows: number }> =>
  page.evaluate(() => {
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
    const term = element?.corviTerminal;
    return { cols: term?.cols ?? 0, rows: term?.rows ?? 0 };
  });
/** The grid's geometry and the vertical overlay scrollbar, for the full-width fit: how much of the
 * host the grid uses, and whether the scrollbar sits over the grid rather than in a reserved strip. */
type TerminalLayout = {
  readonly cols: number;
  readonly cellWidth: number;
  readonly contentWidth: number;
  readonly gridWidth: number;
  readonly gridRight: number;
  readonly hostRight: number;
  readonly paddingRight: number;
  /** How far the grid's nearest edges are from the host's, and how round the host's corner is. */
  readonly inset: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly cornerRadius: number;
  readonly scrollbar: {
    readonly classes: string;
    readonly position: string;
    readonly pointerEvents: string;
    readonly left: number;
    readonly right: number;
  } | null;
};
const terminalLayout = (page: Page): Promise<TerminalLayout | null> =>
  page.evaluate(() => {
    type Internals = {
      cols?: number;
      element?: HTMLElement;
      _core?: {
        screenElement?: HTMLElement;
        _renderService?: { dimensions?: { css?: { cell?: { width?: number } } } };
      };
    };
    const term = (
      document.querySelector(".terminal-screen") as (HTMLElement & { corviTerminal?: Internals }) | null
    )?.corviTerminal;
    const element = term?.element;
    const host = element?.parentElement;
    const grid = term?._core?.screenElement;
    if (!term || !element || !host || !grid) return null;
    const hostStyle = getComputedStyle(host);
    const elementStyle = getComputedStyle(element);
    const paddingWidth =
      (parseFloat(elementStyle.paddingLeft) || 0) + (parseFloat(elementStyle.paddingRight) || 0);
    const cellWidth = term._core?._renderService?.dimensions?.css?.cell?.width ?? 0;
    const hostRect = host.getBoundingClientRect();
    const gridRect = grid.getBoundingClientRect();
    const bar = document.querySelector(
      ".terminal-screen .xterm-scrollable-element > .xterm-scrollbar.xterm-vertical",
    ) as HTMLElement | null;
    const barStyle = bar ? getComputedStyle(bar) : null;
    const barRect = bar?.getBoundingClientRect();
    return {
      cols: term.cols ?? 0,
      cellWidth,
      contentWidth: (parseFloat(hostStyle.width) || 0) - paddingWidth,
      gridWidth: gridRect.width,
      gridRight: gridRect.right,
      hostRight: hostRect.right,
      paddingRight: parseFloat(elementStyle.paddingRight) || 0,
      inset: {
        left: gridRect.left - hostRect.left,
        top: gridRect.top - hostRect.top,
        right: hostRect.right - gridRect.right,
        bottom: hostRect.bottom - gridRect.bottom,
      },
      cornerRadius: parseFloat(hostStyle.borderTopLeftRadius) || 0,
      scrollbar:
        bar && barStyle && barRect
          ? {
              classes: bar.className,
              position: barStyle.position,
              pointerEvents: barStyle.pointerEvents,
              left: barRect.left,
              right: barRect.right,
            }
          : null,
    };
  });

/** Type one command and wait for its output to appear on the screen (not merely be echoed). */
const typeUntilText = async (page: Page, command: string, needle: string): Promise<void> => {
  await awaitAttached(page);
  await page.keyboard.type(`${command}\n`);
  const shown = await poll(
    () => terminalText(page),
    (text) => text.includes(needle),
    budget(30_000),
  );
  if (!shown.includes(needle)) {
    throw new Error(`the terminal never showed ${needle} (tail ${JSON.stringify(shown.slice(-200))})`);
  }
};

/** Type one command and wait for its output. The attach gate makes a lost keystroke a bug rather
 * than a retry, so a command whose effect cannot be repeated (a large stream) is safe here. */
const typeOnceUntil = async (page: Page, command: string, needle: string, ms = 2000): Promise<void> => {
  await awaitAttached(page);
  await page.keyboard.type(`${command}\n`);
  await until(async () => (await terminalText(page)).includes(needle), true, budget(ms));
};

const usable = await browserAvailable();
if (usable) await requireFreshWebBundle();

let tmp: string;
let browser: Browser;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
const id = "PROJ-TERM";
const second = "PROJ-TERM-2";
const live = "PROJ-LIVE";
/** Its own change, so the rapid-switch test's extra window does not shift the shared change's tab
 * counts that later tests assume. */
const rapid = "PROJ-RAPID";
/** Its own change, so the ended-shell test's exit does not remove a window another test expects. */
const exits = "PROJ-EXIT";
/** A change with two windows to start with: exiting one leaves the other. */
const exitsTwo = "PROJ-EXIT-TWO";
/** A change that is never given a window, so its terminal view is the empty one. */
const empty = "PROJ-EMPTY";
/** A change whose dialog is opened and cancelled before any window exists. */
const dialogOnly = "PROJ-DIALOG";
/** A change whose first window is opened while the window-list read is slow. */
const createOnly = "PROJ-CREATE";
/** Its own change, so the window the upload-switch test opens does not shift another's tabs. */
const dropSwitch = "PROJ-DROP-SWITCH";
/** Its own change, so the kitty test's second window does not shift another's tabs. */
const kittyReturn = "PROJ-KITTY";
/** Its own change: closing the active window leaves another one active, which the tests that share
 * `id` would inherit. */
const tabClose = "PROJ-TAB-CLOSE";

const startServer = async (port = 0): Promise<void> => {
  ({ server, url } = await startTestServer(tmp, {
    // Shrink the host's replay ring for the restart test: it deliberately outruns the ring so only
    // the server's persisted screen can bring the deep marker back.
    env: { CORVI_PORT: String(port), CORVI_HOST_REPLAY_BYTES: "131072" },
  }));
};

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("term");
  await startServer();
  const repo = join(tmp, "repo");
  await runSh(["git", "init", "-b", "main", repo]);
  await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id, checkouts: checkoutsOf([repo]) }),
  });
  const repo2 = join(tmp, "repo2");
  await runSh(["git", "init", "-b", "main", repo2]);
  await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id: second, checkouts: checkoutsOf([repo2]) }),
  });
  const repo3 = join(tmp, "repo3");
  await runSh(["git", "init", "-b", "main", repo3]);
  await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id: live, checkouts: checkoutsOf([repo3]) }),
  });
  const repo4 = join(tmp, "repo4");
  await runSh(["git", "init", "-b", "main", repo4]);
  await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id: rapid, checkouts: checkoutsOf([repo4]) }),
  });
  const repo5 = join(tmp, "repo5");
  await runSh(["git", "init", "-b", "main", repo5]);
  await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id: exits, checkouts: checkoutsOf([repo5]) }),
  });
  for (const [change, repo] of [
    [exitsTwo, "repo6"],
    [empty, "repo7"],
    [dialogOnly, "repo8"],
    [createOnly, "repo9"],
    [dropSwitch, "repo10"],
    [kittyReturn, "repo11"],
    [tabClose, "repo12"],
  ] as const) {
    const at = join(tmp, repo);
    await runSh(["git", "init", "-b", "main", at]);
    await fetch(`${url}/api/changes`, {
      method: "POST",
      body: JSON.stringify({ id: change, checkouts: checkoutsOf([at]) }),
    });
  }
  browser = await launchBrowser();
}, 120_000);

afterEach(async () => {
  await closePages(browser, "terminal");
});

afterAll(async () => {
  if (!usable) return;
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

const openTerminal = async (change: string): Promise<{ page: Page; dir: string }> => {
  const page = watchPage(await browser.newPage({ viewport: { width: 1200, height: 800 } }));
  await page.goto(`${url}/changes/${change}/terminals`);
  // A window is opened, not implied. Wait for the page to know which it is — a window tab, or a view
  // with the whole page because the change has nothing open — and open the change's first window when there is none; a change an
  // earlier test left a window on attaches to that one.
  await page.waitForFunction(
    () =>
      document.querySelector(".change-tabs [data-window-index]") !== null ||
      document.querySelector(".change-body.panel-full") !== null,
    null,
    { timeout: 20_000 },
  );
  if ((await page.locator(".change-tabs [data-window-index]").count()) === 0) await openFirstWindow(page);
  await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
  await page.locator(".terminal-screen").click();
  await awaitAttached(page);
  return { page, dir: join(tmp, "changes", change) };
};

/** The change's windows, as the server lists them: what "no window" is measured against. */
const windowsOf = async (change: string): Promise<{ id: string; active: boolean }[]> =>
  (await (await fetch(`${url}/api/changes/${change}/terminal/windows`)).json()) as {
    id: string;
    active: boolean;
  }[];

/** The live host sessions of one change. A window is a host session, so this is the count a
 * read of the window list cannot be wrong about: a shell started behind the page's back shows
 * here even if nothing attached to it. */
const hostSessionsOf = async (change: string): Promise<string[]> => {
  const host = await ensureHost({
    socket: join(tmp, "state", "corvi", "host.sock"),
    checkout: process.cwd(),
    buildId: hostBuildId(),
    runtime: "node",
  });
  const live = (await host.client.list()).filter((entry) => entry.metadata?.change === change && entry.alive);
  host.client.close();
  return live.map((entry) => entry.id);
};

test("a Bun server says it has no terminal rather than opening a silent socket", async () => {
  const { terminalUnavailable } = await import("@corvi/terminals/node/session");
  expect(terminalUnavailable()).toContain("needs Node");
});

test.skipIf(!usable)(
  "a refused named-pane upgrade does not take the server down",
  async () => {
    // A raw upgrade naming a pane that is gone: the route answers a refusal, the client resets before
    // that answer is written, and the server must keep serving. Without the raw-socket error handling
    // the Node server dies on the reset (ECONNRESET) and the request below never answers.
    const port = Number(new URL(url).port);
    const path = `/api/changes/${id}/terminal/socket?cols=80&rows=24&session=w-gone-pane`;
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(
        [
          `GET ${path} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Version: 13",
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          "",
          "",
        ].join("\r\n"),
      );
    });
    socket.on("error", () => undefined);
    // Nothing outside the server says that the request arrived, nor that the reset did: time for each.
    await Bun.sleep(250);
    socket.resetAndDestroy();
    await Bun.sleep(250);

    const response = await fetch(`${url}/api/workspaces`);
    expect(response.ok).toBe(true);
  },
  45_000,
);

test.skipIf(!usable)(
  "the terminal tab runs a shell in the change directory",
  async () => {
    const { page, dir } = await openTerminal(id);
    await runCommand(page, "pwd > out.txt", join(dir, "out.txt"), `${dir}\n`);
    expect(await fileText(join(dir, "out.txt"))).toBe(`${dir}\n`);
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a terminal outlives the server that started it, deep scrollback and all",
  async () => {
    const { page, dir } = await openTerminal(id);
    const before = join(dir, "survived-before.txt");
    // Prove the shell has the variable before anything restarts: the export and the read are the
    // same command, so the file cannot say "yes" unless the shell really exported it.
    await runCommand(page, `export CORVI_SURVIVED=yes; echo "$CORVI_SURVIVED" > ${before}`, before, "yes\n");
    expect(await fileText(before)).toBe("yes\n");
    // A marker followed by more than the host ring (shrunk for this test): by the time the server is
    // killed the ring has evicted the marker, so only the screen the server persisted can bring it
    // back.
    await typeOnceUntil(page, "echo SRV-DEEP-MARKER", "SRV-DEEP-MARKER", 15_000);
    await typeOnceUntil(
      page,
      "head -c 320000 /dev/zero | tr '\\0' X; echo SRV-FILLER-DONE",
      "SRV-FILLER-DONE",
      60_000,
    );
    expect(await terminalText(page)).toContain("SRV-DEEP-MARKER");

    // The override must really have reached the host: otherwise the 4 MiB default ring would still
    // hold the marker and the restart would pass by replay, not by the persisted screen. Ask the
    // host directly whether a resume from zero is truncated.
    const windows = (await (await fetch(`${url}/api/changes/${id}/terminal/windows`)).json()) as {
      readonly active: boolean;
      readonly activePane: string;
    }[];
    const pane = windows.find((window) => window.active)?.activePane;
    if (pane === undefined) throw new Error("the terminal has no active pane");
    const host = await ensureHost({
      socket: join(tmp, "state", "corvi", "host.sock"),
      checkout: process.cwd(),
      buildId: hostBuildId(),
      runtime: "node",
    });
    const replay = await host.client.attach(pane, 0);
    expect(replay.truncated).toBe(true);
    expect(replay.oldestSeq).toBeGreaterThan(0);
    await host.client.detach(pane).catch(() => undefined);
    host.client.close();

    server.kill();
    await server.exited;
    await startServer();

    // A fresh page on the restarted server: the deep marker proves the persisted screen was seeded,
    // and the exported variable proves the same shell is underneath it.
    const again = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await again.goto(`${url}/changes/${id}/terminals`);
    await again.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await again.locator(".terminal-screen").click();
    // Assert the read that satisfied the wait, rather than a second read that could race a late
    // reset: the scrollback really is back.
    const restored = await poll(
      () => terminalText(again),
      (text) => text.includes("SRV-DEEP-MARKER"),
      budget(30_000),
    );
    expect(restored).toContain("SRV-DEEP-MARKER");
    await runCommand(
      again,
      `echo "$CORVI_SURVIVED" > ${join(dir, "survived.txt")}`,
      join(dir, "survived.txt"),
      "yes\n",
    );
    expect(await fileText(join(dir, "survived.txt"))).toBe("yes\n");
    await again.close();
    await page.close();
  },
  180_000,
);

test.skipIf(!usable)(
  "the page reconnects to a restarted server without a reload",
  async () => {
    const { page, dir } = await openTerminal(id);
    await runCommand(
      page,
      `echo ONE > ${join(dir, "reconnect-1.txt")}`,
      join(dir, "reconnect-1.txt"),
      "ONE\n",
    );

    // Restart on the same port: the page's URL (and so its WebSocket host) is unchanged, which is
    // what a real relaunch on a fixed port looks like in development.
    const port = Number(new URL(url).port);
    server.kill();
    await server.exited;
    await startServer(port);

    // The same page, no reload: the bounded-backoff reconnect brings the socket back itself.
    await runCommand(
      page,
      `echo TWO > ${join(dir, "reconnect-2.txt")}`,
      join(dir, "reconnect-2.txt"),
      "TWO\n",
    );
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "the window strip is the server's registry: a new tab is its own shell",
  async () => {
    const { page, dir } = await openTerminal(id);
    const tabs = page.locator(".window-tab:not(.new)");
    await tabs.first().waitFor({ timeout: 15_000 });
    expect(await tabs.count()).toBe(1);
    // The first window's id: a window you open later takes the row's leading place, so the
    // position says nothing about which window is which.
    const firstWindowId = await tabs.first().getAttribute("data-window-id");

    // A marker in the first window's shell. The checked file holds the variable's own value, so it
    // can only pass once the export ran.
    await runCommand(
      page,
      `export TAB_MARK=one; echo "$TAB_MARK" > ${join(dir, "tab-set.txt")}`,
      join(dir, "tab-set.txt"),
      "one\n",
    );

    await page.locator(".window-tab.new").click();

    await page.waitForSelector(".new-terminal-dialog[open]");

    await page.keyboard.press("1");

    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await until(() => tabs.count(), 2);

    // The navigation column says the change has terminals: its activity icon opens one of the
    // registry's windows.
    const tabIds = await tabs.evaluateAll((all) => all.map((tab) => tab.getAttribute("data-window-id")));
    const activity = page.locator(".sidebar .entry.change.current .activity");
    expect(tabIds).toContain(await activity.getAttribute("data-window-id"));

    // The tab strip names the window the server made active; the command below proves the input
    // follows it.
    expect(await page.locator(".window-tab.current").getAttribute("data-window-id")).toBeTruthy();

    // The new window is active and is its own pty: a fresh shell without the first one's marker.
    await runCommand(
      page,
      `echo "\${TAB_MARK:-none}" > ${join(dir, "new-tab.txt")}`,
      join(dir, "new-tab.txt"),
      "none\n",
    );

    // Selecting the first window's tab attaches back to its own shell, marker intact. Both tabs
    // share a label (two shells in the change directory), so the window's id is what says the
    // switch landed; the pane's own attach follows it, and `runCommand` waits for that before
    // typing.
    await page.locator(`.window-tab[data-window-id="${firstWindowId}"]`).click();
    await until(
      () => page.locator(".window-tab.current").getAttribute("data-window-id"),
      firstWindowId,
      budget(20_000),
    );
    await runCommand(
      page,
      `echo "\${TAB_MARK:-none}" > ${join(dir, "first-tab.txt")}`,
      join(dir, "first-tab.txt"),
      "one\n",
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a window is named where its shell is, with what runs there in brackets",
  async () => {
    const { page, dir } = await openTerminal(id);
    // The tab of the window the page is attached to: a window opened earlier may now be a later
    // position, and the pane types into the active one.
    const tab = page.locator(".window-tab.current").first();
    await tab.waitFor({ timeout: 20_000 });
    const windowId = await tab.getAttribute("data-window-id");
    expect(windowId).toBeTruthy();
    await awaitAttached(page);
    const label = async (): Promise<string> => (await tab.locator(".label").innerText()).trim();
    // The place is the directory the shell announces (OSC 7), not the change the window was
    // opened in; the process in front of it follows in brackets, as a terminal shows it. This
    // shell's prompt announces nothing of its own, so the test announces a place for it.
    await page.keyboard.type("printf '\\033]7;file://host/tmp\\007'\n");
    await until(async () => /^tmp \(\w+\)$/.test(await label()), true, budget(30_000));
    // A command holds the brackets while it runs and gives them back to the shell afterwards; the
    // place is what stays put. The navigation column says the same thing, from one server answer.
    await page.keyboard.type("sleep 8\n");
    await until(label, "tmp (sleep)", budget(30_000));
    await until(async () => /^tmp \(\w+\)$/.test(await label()), true, budget(30_000));
    // Put the shared window back where it was found: the suite reuses this change, and the later
    // tests open windows "here", which is the change's own directory for them.
    await page.keyboard.type(`printf '\\033]7;file://host${dir}\\007'\n`);
    await until(async () => /^PROJ-TERM \(\w+\)$/.test(await label()), true, budget(30_000));
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a window can be named from its tab, and the name survives a reload",
  async () => {
    const { page } = await openTerminal(id);
    const tab = page.locator(".window-tab:not(.new)").first();
    await tab.waitFor({ timeout: 20_000 });
    const windowId = await tab.getAttribute("data-window-id");
    expect(windowId).toBeTruthy();
    const defaultLabel = (await tab.locator(".label").innerText()).trim();

    // Right-click the tab: the strip's own menu, drawn by the page.
    await tab.click({ button: "right" });
    const menu = page.locator(".window-menu");
    await menu.waitFor({ timeout: 5_000 });
    expect(await menu.locator("button").allInnerTexts()).toEqual(["Rename", "Close"]);
    await menu.locator("button", { hasText: "Rename" }).click();

    // No name was given yet, so the field is empty and the default is the placeholder.
    const dialog = page.locator("dialog.window-rename");
    await dialog.waitFor({ state: "visible", timeout: 5_000 });
    const field = dialog.locator("input");
    expect(await field.inputValue()).toBe("");
    expect(await field.getAttribute("placeholder")).toBe(defaultLabel);
    await field.fill("Build logs");
    await dialog.locator("button", { hasText: "OK" }).click();

    // The tab names the window, and the tooltip says where it is and what runs in it. The name and the tooltip are separate facts, so the name need not
    // appear in the tooltip; the old `ctrl-b` chord in it was never implemented.
    await until(async () => (await tab.locator(".label").innerText()).trim(), "Build logs", budget(10_000));
    expect(await tab.getAttribute("title")).toContain(" in ");
    expect(await tab.getAttribute("title")).not.toContain("ctrl-b");

    // A reload reads the registry, which is where the name lives.
    await page.reload();
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    const reloaded = page.locator(`.window-tab[data-window-id="${windowId}"] .label`);
    await until(async () => (await reloaded.innerText()).trim(), "Build logs", budget(15_000));

    // Opening it again starts from the name you gave; an empty field clears it back to the default.
    await page.locator(`.window-tab[data-window-id="${windowId}"]`).click({ button: "right" });
    await page.locator(".window-menu button", { hasText: "Rename" }).click();
    const again = page.locator("dialog.window-rename");
    await again.waitFor({ state: "visible", timeout: 5_000 });
    expect(await again.locator("input").inputValue()).toBe("Build logs");
    await again.locator("input").fill("");
    await again.locator("button", { hasText: "OK" }).click();
    await until(
      async () => (await page.locator(`.window-tab[data-window-id="${windowId}"] .label`).innerText()).trim(),
      defaultLabel,
      budget(10_000),
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a window can be closed from its tab's menu, and the terminal keeps the keyboard",
  async () => {
    const { page } = await openTerminal(tabClose);
    await page.locator(".window-tab.current").waitFor({ timeout: 20_000 });
    const tabs = page.locator(".window-tab:not(.new)");
    const before = await tabs.count();
    const created = await page.evaluate(async (change) => {
      const answer = await fetch(`/api/changes/${change}/terminal/windows`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "new" }),
      });
      return ((await answer.json()) as { id: string; active: boolean }[]).find((w) => w.active)?.id;
    }, tabClose);
    const tab = page.locator(`.window-tab[data-window-id="${created}"]`);
    await tab.waitFor({ timeout: 20_000 });

    await tab.click({ button: "right" });
    await page.locator(".window-menu").getByRole("menuitem", { name: "Close" }).click();
    await until(() => tab.count(), 0, budget(10_000));
    expect(await page.locator(".window-menu").count()).toBe(0);
    // A shell at its prompt has nothing to lose: no question first.
    expect(await page.locator("dialog.window-close[open]").count()).toBe(0);
    expect(await tabs.count()).toBe(before);
    // The window that is left is the one shown, and typing goes to it.
    await page.locator(".window-tab.current").waitFor({ timeout: 10_000 });
    await until(
      () => page.evaluate(() => document.activeElement?.className ?? ""),
      "xterm-helper-textarea",
      budget(10_000),
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "Close asks first when something still runs in the window; Cancel keeps it",
  async () => {
    const { page } = await openTerminal(tabClose);
    await page.locator(".window-tab.current").waitFor({ timeout: 20_000 });
    const created = await page.evaluate(async (change) => {
      const answer = await fetch(`/api/changes/${change}/terminal/windows`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "new" }),
      });
      return ((await answer.json()) as { id: string; active: boolean }[]).find((w) => w.active)?.id;
    }, tabClose);
    const tab = page.locator(`.window-tab[data-window-id="${created}"]`);
    await tab.waitFor({ timeout: 20_000 });
    await until(
      () => page.evaluate(() => document.activeElement?.className ?? ""),
      "xterm-helper-textarea",
      budget(10_000),
    );
    await page.keyboard.type("sleep 600\n");
    // The tooltip names what runs, from the same read that says the window is busy.
    await until(
      async () => (await tab.getAttribute("title"))?.includes("(sleep)") ?? false,
      true,
      budget(15_000),
    );

    const dialog = page.locator("dialog.window-close");
    await tab.click({ button: "right" });
    await page.locator(".window-menu").getByRole("menuitem", { name: "Close" }).click();
    await dialog.waitFor({ state: "visible", timeout: 5_000 });
    expect(await dialog.locator("p").innerText()).toContain("sleep");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden", timeout: 5_000 });
    expect(await tab.count()).toBe(1);
    await until(
      () => page.evaluate(() => document.activeElement?.className ?? ""),
      "xterm-helper-textarea",
      budget(10_000),
    );

    await tab.click({ button: "right" });
    await page.locator(".window-menu").getByRole("menuitem", { name: "Close" }).click();
    await dialog.waitFor({ state: "visible", timeout: 5_000 });
    await dialog.getByRole("button", { name: "Close" }).click();
    await until(() => tab.count(), 0, budget(10_000));
    await page.locator(".window-tab.current").waitFor({ timeout: 10_000 });
    await until(
      () => page.evaluate(() => document.activeElement?.className ?? ""),
      "xterm-helper-textarea",
      budget(10_000),
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "the tab menu closes on Escape and on a click elsewhere, and never opens on the fixed tabs",
  async () => {
    const { page } = await openTerminal(id);
    // The window the page is attached to: a window opened later leads the row, and another test's
    // window may never have announced its place, so the first tab is not "this change's shell".
    const tab = page.locator(".window-tab.current").first();
    await tab.waitFor({ timeout: 20_000 });
    const menu = page.locator(".window-menu");
    // The name follows what runs in front of the shell and arrives asynchronously; record it only
    // once it has the shell's own name in brackets.
    await waitFor(
      "the window to be named after its shell",
      async () => /^PROJ-TERM \(\w+\)$/.test((await tab.locator(".label").innerText()).trim()),
      budget(10_000),
    );
    const before = (await tab.locator(".label").innerText()).trim();

    // Focus is still in the terminal after the right-click, and the Escape the menu swallows never
    // reaches the pty: `cat` echoes a raw ^[ back onto the screen when it does. This is what makes
    // the capture-phase stopPropagation observable rather than incidental.
    await awaitAttached(page);
    await page.keyboard.type("cat\n");
    await tab.click({ button: "right" });
    await menu.waitFor({ timeout: 5_000 });
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.className ?? "")).toBe(
      "xterm-helper-textarea",
    );
    await page.keyboard.press("Escape");
    await until(() => menu.count(), 0, budget(5_000));
    await page.keyboard.type("ESC_MARKER\n");
    await until(async () => (await terminalText(page)).includes("ESC_MARKER"), true, budget(10_000));
    expect(await terminalText(page)).not.toContain("^[");
    // Leave cat before the rest of the test types at a prompt. The name follows the process in
    // front of the shell, so it comes back asynchronously after cat is gone; wait for it rather
    // than assuming a fixed pause is long enough.
    await page.keyboard.press("Control+C");
    await until(async () => (await tab.locator(".label").innerText()).trim(), before, budget(20_000));

    // A click anywhere else dismisses it too.
    await tab.click({ button: "right" });
    await menu.waitFor({ timeout: 5_000 });
    await page.locator(".terminal-screen").click();
    await until(() => menu.count(), 0, budget(5_000));

    // "new" is the strip's fixed end, not a window: it has no menu.
    await page.locator(".window-tab.new").click({ button: "right" });
    await Bun.sleep(300); // room for a menu to open, which must not
    expect(await menu.count()).toBe(0);
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "cancelling or escaping a rename keeps the name and gives the terminal the keyboard",
  async () => {
    const { page } = await openTerminal(id);
    const tab = page.locator(".window-tab.current").first();
    await tab.waitFor({ timeout: 20_000 });
    await waitFor(
      "the window to be named after its shell",
      async () => /^PROJ-TERM \(\w+\)$/.test((await tab.locator(".label").innerText()).trim()),
      budget(10_000),
    );
    const defaultLabel = (await tab.locator(".label").innerText()).trim();
    const dialog = page.locator("dialog.window-rename");
    const openRename = async (): Promise<void> => {
      await tab.click({ button: "right" });
      await page.locator(".window-menu button", { hasText: "Rename" }).click();
      await dialog.waitFor({ state: "visible", timeout: 5_000 });
    };
    // What has the keyboard once the dialog is gone. The dialog's menu button is unmounted before
    // `showModal`, so the browser has nothing to restore to: the page has to hand it back.
    const focusedClass = (): Promise<string> =>
      page.evaluate(() => (document.activeElement as HTMLElement | null)?.className ?? "");

    // Escape cancels: nothing is stored, and the terminal can be typed in again.
    await openRename();
    await dialog.locator("input").fill("Never saved");
    await page.keyboard.press("Escape");
    await until(() => page.locator("dialog.window-rename[open]").count(), 0, budget(5_000));
    expect((await tab.locator(".label").innerText()).trim()).toBe(defaultLabel);
    await until(focusedClass, "xterm-helper-textarea", budget(5_000));

    // Cancel does the same, and the next Rename still starts from the default: nothing was stored.
    await openRename();
    await dialog.locator("input").fill("Never saved either");
    await dialog.locator("button", { hasText: "Cancel" }).click();
    await until(() => page.locator("dialog.window-rename[open]").count(), 0, budget(5_000));
    expect((await tab.locator(".label").innerText()).trim()).toBe(defaultLabel);
    await until(focusedClass, "xterm-helper-textarea", budget(5_000));
    await openRename();
    expect(await dialog.locator("input").inputValue()).toBe("");
    await page.keyboard.press("Escape");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "what is typed after a press outside the terminal goes to the shell",
  async () => {
    const { page } = await openTerminal(id);
    await awaitAttached(page);
    const focusedClass = (): Promise<string> =>
      page.evaluate(() => (document.activeElement as HTMLElement | null)?.className ?? "");
    const typeInShell = async (marker: string): Promise<void> => {
      await until(focusedClass, "xterm-helper-textarea", budget(5_000));
      await page.keyboard.type(`echo ${marker}\n`);
      await until(async () => (await terminalText(page)).includes(marker), true, budget(10_000));
    };

    // A button that stays on the page, and a part of the page that is no control at all.
    await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
    await page.locator(".change-panel").waitFor({ timeout: budget(5_000) });
    await typeInShell("AFTER_STRIP");
    await page.locator(".change-bar .change-name").click();
    await typeInShell("AFTER_BLANK");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "rapid window switching keeps the screen the tab names",
  async () => {
    const { page } = await openTerminal(rapid);
    const tabs = page.locator(".window-tab:not(.new)");
    await tabs.first().waitFor({ timeout: 15_000 });
    // Which tab is which is its own business: a window opened later leads the row, so the two are
    // told apart by their ids.
    const aId = await tabs.first().getAttribute("data-window-id");

    // One marker per window's shell, so the rendered buffer says which screen the pane holds.
    await typeUntilText(page, "echo RAPID_A_MARK", "RAPID_A_MARK");
    await page.locator(".window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await until(() => tabs.count(), 2);
    const bId = await page
      .locator(`.window-tab:not(.new):not([data-window-id="${aId}"])`)
      .getAttribute("data-window-id");
    await typeUntilText(page, "echo RAPID_B_MARK", "RAPID_B_MARK");

    // A -> B -> A back to back: the second click lands as soon as it can, before B's screen has had
    // time to settle. Repeated, because the bug is about arrival order. (The guard itself is pinned
    // deterministically in packages/ui-terminal/test/socketTarget.test.ts.)
    for (let round = 0; round < 5; round++) {
      await page.locator(`.window-tab[data-window-id="${bId}"]`).click();
      await page.locator(`.window-tab[data-window-id="${aId}"]`).click();
      await until(
        () => page.locator(".window-tab.current").getAttribute("data-window-id"),
        aId,
        budget(20_000),
      );
      // A's screen came back, and B's is not in it.
      await until(async () => (await terminalText(page)).includes("RAPID_A_MARK"), true, budget(20_000));
      expect(await terminalText(page)).not.toContain("RAPID_B_MARK");
    }
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "a delayed window list never claims the session is gone",
  async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    // Hold the window list: the pane attaches to a window, so nothing is asked for until the list
    // says the change has one — and until then the view claims nothing either, neither that the
    // change has no terminal nor that the shells are lost.
    let held = 0;
    await page.route("**/api/terminals", async (route) => {
      held += 1;
      await Bun.sleep(9000);
      await route.continue();
    });
    await page.goto(`${url}/changes/${id}/terminals`);
    await page.waitForSelector(".change-tabs .window-tab");
    expect(held).toBeGreaterThan(0);
    expect(await page.locator(".terminal-screen").count()).toBe(0);
    expect(await page.locator(".change-panel").count()).toBe(0);
    expect(await page.locator(".terminal-gone").count()).toBe(0);
    // The list arrives and the strip appears without a reload; the pane attaches to the window the
    // change already had, with no loss message.
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 20_000 });
    await awaitAttached(page);
    await page.locator(".window-tab:not(.new)").first().waitFor({ timeout: 20_000 });
    expect(await page.locator(".terminal-gone").count()).toBe(0);
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "rapid selections settle on the last one when an earlier response is slow",
  async () => {
    const { page } = await openTerminal(rapid);
    const tabs = page.locator(".window-tab:not(.new)");
    await tabs.first().waitFor({ timeout: 15_000 });
    // The shared change may already carry windows from an earlier test in this file.
    if ((await tabs.count()) < 2) {
      await page.locator(".window-tab.new").click();
      await page.waitForSelector(".new-terminal-dialog[open]");
      await page.keyboard.press("1");
      await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
      await until(async () => (await tabs.count()) >= 2, true, budget(20_000));
    }

    // The first selection request is held; the second must still win. Conflicting operations are
    // serialized per change, so the page does not send the second until the first has answered.
    let posts = 0;
    await page.route("**/api/changes/*/terminal/windows", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      if (posts === 1) await Bun.sleep(1200);
      await route.continue();
    });

    // Away from the window the change is on, then straight back, whichever tab the earlier tests
    // left current. A tab turns current only when the server answers, so `back` is current before
    // the clicks as well as after: the end state alone proves nothing. Wait for the second selection
    // to leave — it goes once the held first one has answered — and then for the page to settle on
    // it; the held answer, older, must not have rolled it back.
    await awaitAttached(page);
    const current = await page.locator(".window-tab.current").getAttribute("data-window-index");
    const back = current ?? "1";
    const away = back === "0" ? "1" : "0";
    await page.locator(`.window-tab[data-window-index="${away}"]`).click();
    await page.locator(`.window-tab[data-window-index="${back}"]`).click();
    await until(async () => posts >= 2, true, budget(20_000));
    await until(
      () => page.locator(".window-tab.current").getAttribute("data-window-index"),
      back,
      budget(20_000),
    );
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "a failed selection is said, not silently dropped",
  async () => {
    const { page } = await openTerminal(rapid);
    const tabs = page.locator(".window-tab:not(.new)");
    await tabs.first().waitFor({ timeout: 15_000 });
    // The shared change may already carry windows from an earlier test in this file.
    if ((await tabs.count()) < 2) {
      await page.locator(".window-tab.new").click();
      await page.waitForSelector(".new-terminal-dialog[open]");
      await page.keyboard.press("1");
      await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
      await until(async () => (await tabs.count()) >= 2, true, budget(20_000));
    }

    // The next selection is refused by the server: the page must say so rather than leave the old
    // selection on screen as if the click had never happened.
    await page.route("**/api/changes/*/terminal/windows", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "the registry refused" }),
      });
    });
    await tabs.nth(0).click();
    await page.locator(".error-banner").waitFor({ timeout: budget(20_000) });
    expect(await page.locator(".error-banner").innerText()).toContain("the registry refused");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "exiting the only shell leaves no window, starts nothing, and gives a view the page",
  async () => {
    const { page } = await openTerminal(exits);
    await awaitAttached(page);
    // The click in openTerminal can land while the pane is still attaching, leaving the keyboard
    // in the previous window's shell; take it deliberately before typing a command that must
    // reach this pty.
    await focusVisiblePane(page);
    expect(await hostSessionsOf(exits)).toHaveLength(1);

    await page.keyboard.type("exit\n");
    // The shell is gone, so the change has no window left: its plan takes the terminal's place,
    // with the "+" the way back in, and the URL stays where it was.
    await page.locator(".change-body.panel-full .change-panel").waitFor({ timeout: budget(20_000) });
    expect(new URL(page.url()).pathname).toBe(`/changes/${exits}/terminals`);
    expect(await windowsOf(exits)).toEqual([]);
    // And no shell was started in its place. The list already said so; this is the pty count, which
    // a window the page never attached to would have shown up in.
    await Bun.sleep(2000); // room for a shell to be started, which must not be
    expect(await hostSessionsOf(exits)).toEqual([]);
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "with two windows, exiting one leaves the other and starts nothing",
  async () => {
    const { page } = await openTerminal(exitsTwo);
    const tabs = page.locator(".window-tab:not(.new)");
    await tabs.first().waitFor({ timeout: 15_000 });
    // A second window, so there is one to be left with. It leads the row and is the one on screen.
    await page.locator(".window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await until(() => tabs.count(), 2);
    await awaitAttached(page);
    expect(await hostSessionsOf(exitsTwo)).toHaveLength(2);

    await focusVisiblePane(page);
    await page.keyboard.type("exit\n");
    // The window that exited is dropped and the change keeps the other one: the page stays on the
    // terminal view, which is where the window it still has belongs.
    await until(() => tabs.count(), 1);
    expect(new URL(page.url()).pathname).toBe(`/changes/${exitsTwo}/terminals`);
    expect(await windowsOf(exitsTwo)).toHaveLength(1);
    // The survivor is a real shell, not a window record with nothing behind it.
    const after = join(tmp, "changes", exitsTwo, "after-exit.txt");
    await runCommand(page, `pwd > ${after}`, after, `${join(tmp, "changes", exitsTwo)}\n`);
    // One pty left, and no second one started for the window that went.
    await Bun.sleep(2000); // room for a shell to be started, which must not be
    expect(await hostSessionsOf(exitsTwo)).toHaveLength(1);
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "a change with no windows shows the + and its plan over the whole page",
  async () => {
    const page = watchPage(await browser.newPage({ viewport: { width: 1200, height: 800 } }));
    // Having no window is a claim about a read, so it waits for one: hold the window list, check
    // that no view has taken the terminal's place yet, then let it answer.
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/terminals", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`${url}/changes/${empty}/terminals`);
    await page.waitForSelector(".change-tabs .window-tab");
    expect(await page.locator(".change-panel").count()).toBe(0);
    expect(await page.locator(".terminal-screen").count()).toBe(0);
    release();

    await page
      .locator('.change-body.panel-full .change-panel[aria-label="Plan"]')
      .waitFor({ timeout: budget(20_000) });
    // The window group is the "+" alone: nothing to switch to, and nothing to attach to.
    expect(await page.locator(".window-tab.new").count()).toBe(1);
    expect(await page.locator(".window-tab:not(.new)").count()).toBe(0);
    expect(await page.locator(".terminal-screen").count()).toBe(0);

    // The "+" is the way in: it opens the first window, and the terminal has the page.
    await page.locator(".window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await page
      .locator(".window-tab:not(.new)")
      .first()
      .waitFor({ timeout: budget(20_000) });
    await page.locator(".change-panel").waitFor({ state: "detached", timeout: budget(20_000) });
    await page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(30_000) });
    expect(await windowsOf(empty)).toHaveLength(1);
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "opening the new-terminal dialog from the dashboard creates nothing before OK",
  async () => {
    const page = watchPage(await browser.newPage({ viewport: { width: 1200, height: 800 } }));
    await page.goto(`${url}/changes/${dialogOnly}`);
    await page.waitForSelector(".change-tabs button.window-tab.new");
    await page.locator(".change-tabs button.window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    // Nothing exists while the dialog is open: no window, no shell, and the page it was opened
    // from is still the page.
    expect(new URL(page.url()).pathname).toBe(`/changes/${dialogOnly}`);
    expect(await windowsOf(dialogOnly)).toEqual([]);
    expect(await page.locator(".terminal-screen").count()).toBe(0);
    await Bun.sleep(1500); // room for a shell to be started, which must not be
    expect(await hostSessionsOf(dialogOnly)).toEqual([]);

    // Cancel creates nothing either.
    await page.keyboard.press("Escape");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    expect(await windowsOf(dialogOnly)).toEqual([]);

    // OK is what opens it: the new window shows beside the view the dialog was opened from.
    await page.locator(".change-tabs button.window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(30_000) });
    expect(await windowsOf(dialogOnly)).toHaveLength(1);
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "OK never shows the change as having no window, even while the window list read is held",
  async () => {
    const page = watchPage(await browser.newPage({ viewport: { width: 1200, height: 800 } }));
    await page.goto(`${url}/changes/${createOnly}/terminals`);
    // The plan in the terminal's place proves the first read answered, which is what makes the claim live; then the
    // next read is held, so a create that only asks for a re-read leaves the page on that claim
    // for the whole round trip.
    await page.locator(".change-body.panel-full .change-panel").waitFor({ timeout: 20_000 });
    await page.route("**/api/terminals", async (route) => {
      await Bun.sleep(1500);
      await route.continue();
    });

    // The "+" dialog, over the plan it is legitimately showing: the claim is true until OK.
    await page.locator(".change-tabs button.window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    // Every commit from here on is checked: once the dialog has closed on OK, the claim must never
    // be painted, not merely be gone by the end.
    await page.evaluate(() => {
      const seen: boolean[] = [];
      (window as unknown as { __empty: boolean[] }).__empty = seen;
      const record = (): void => {
        const dialogOpen = document.querySelector(".new-terminal-dialog[open]") !== null;
        seen.push(!dialogOpen && document.querySelector(".change-panel") !== null);
      };
      new MutationObserver(record).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["open"],
      });
      record();
    });
    // OK: the create's own answer is what the window list is made of, so there is no moment where
    // the page knows the change has no window.
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await page.locator(".window-tab:not(.new)").first().waitFor({ timeout: 20_000 });
    await page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(30_000) });
    expect(
      await page.evaluate(() => (window as unknown as { __empty: boolean[] }).__empty.some(Boolean)),
    ).toBe(false);
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "every window's pty is the size the page shows",
  async () => {
    const { page, dir } = await openTerminal(id);
    const tabs = page.locator(".window-tab:not(.new)");
    await tabs.first().waitFor({ timeout: 15_000 });

    // (a) the change's first window: its shell starts at the page's grid (the subagent's window is
    // pinned in tests/integration/e2e/terminal/terminalAcceptance.test.ts).
    const firstFile = join(dir, "size-first.txt");
    let firstReported = "";
    const firstDeadline = Date.now() + budget(30_000);
    while (!/^\d+ \d+$/.test(firstReported) && Date.now() < firstDeadline) {
      await page.keyboard.type(`stty size > ${firstFile}\n`);
      await Bun.sleep(200); // the retry's step
      firstReported = (await fileText(firstFile)).trim();
    }
    expect(firstReported).toMatch(/^\d+ \d+$/);
    const [firstRows = 0, firstCols = 0] = firstReported.split(/\s+/).map(Number);
    expect(await terminalSize(page)).toEqual({ cols: firstCols, rows: firstRows });

    // Mark the first window's shell so the new one is provably a different pty; a window created
    // before a page attached (a new tab, a subagent window) opens at a default size, and attaching
    // must resize the pty to the page's grid or wrapping and backspace break.
    await runCommand(
      page,
      `export GEO_MARK=old; echo "$GEO_MARK" > ${join(dir, "geo-set.txt")}`,
      join(dir, "geo-set.txt"),
      "old\n",
    );
    const tabsBefore = await tabs.count();
    await page.locator(".window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    // The change's windows accumulate across the tests in this file, so assert the delta, not 2.
    await until(() => tabs.count(), tabsBefore + 1);
    // The new tab becomes current and its pane attaches only after the switch; typing before the
    // visible pane is attached lands in the old shell (which the marker guard then ignores).
    await page.waitForSelector(".terminal-screen:not([hidden])[data-attached]", {
      timeout: budget(20_000),
    });
    await focusVisiblePane(page);

    // Retry until the command reaches the NEW shell (the marker is absent) and it writes its tty
    // size; the old shell writes nothing, so a stray early keystroke cannot satisfy the check.
    const file = join(dir, "size.txt");
    let reported = "";
    const deadline = Date.now() + budget(30_000);
    while (!/^\d+ \d+$/.test(reported) && Date.now() < deadline) {
      await page.keyboard.type(`[ -z "$GEO_MARK" ] && stty size > ${file} || true\n`);
      await Bun.sleep(200); // the retry's step
      reported = (await fileText(file)).trim();
    }
    expect(reported).toMatch(/^\d+ \d+$/);
    const [rows = 0, cols = 0] = reported.split(/\s+/).map(Number);
    expect(await terminalSize(page)).toEqual({ cols, rows });
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "the grid fills the host and the scrollbar overlays it, hidden until scrolled",
  async () => {
    const { page, dir } = await openTerminal(id);
    const tabs = page.locator(".window-tab:not(.new)");
    await tabs.first().waitFor({ timeout: 15_000 });
    // A fresh window: a new shell with no scrollback, so the overlay starts hidden.
    const before = await tabs.count();
    const earlier = await tabs.evaluateAll((all) => all.map((tab) => tab.getAttribute("data-window-id")));
    await page.locator(".window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await until(() => tabs.count(), before + 1);
    // The new window becomes current. Its id is the thing to wait for: a new window is inserted
    // at the front, so its index says nothing about which window it is.
    const current = async (): Promise<string | null> =>
      page.locator(".window-tab.current").getAttribute("data-window-id");
    await waitFor(
      "the new window to be the current tab",
      async () => {
        const id = await current();
        return id !== null && !earlier.includes(id);
      },
      budget(20_000),
    );
    await awaitAttached(page);
    await waitFor(
      "the terminal grid to settle",
      async () => {
        const layout = await terminalLayout(page);
        return (
          layout !== null &&
          layout.cellWidth > 0 &&
          Math.abs(layout.gridWidth - layout.cols * layout.cellWidth) <= 1
        );
      },
      budget(10_000),
    );

    const layout = await terminalLayout(page);
    expect(layout).not.toBeNull();
    // The grid fills the host's content width: the leftover is under one cell. Before this fit, the
    // scrollbar strip (~14px) was reserved, so the leftover was the strip plus the remainder.
    expect(layout!.cols * layout!.cellWidth).toBeLessThanOrEqual(layout!.contentWidth);
    // Measure the leftover on the rendered rects, not by re-deriving the fit's own arithmetic.
    expect(layout!.hostRight - layout!.paddingRight - layout!.gridRight).toBeLessThan(layout!.cellWidth + 1);
    // The host's corners are round and clip what reaches into them: each corner of the grid is
    // within the radius of the rounding's centre, or the first character would be cut.
    const { inset, cornerRadius } = layout!;
    expect(cornerRadius).toBeGreaterThan(0);
    for (const across of [inset.left, inset.right])
      for (const down of [inset.top, inset.bottom])
        expect(
          Math.hypot(Math.max(0, cornerRadius - across), Math.max(0, cornerRadius - down)),
        ).toBeLessThanOrEqual(cornerRadius);
    // The scrollbar is an absolute overlay, its left edge over the grid rather than in a strip
    // beside it, and its box inside the host's right edge.
    expect(layout!.scrollbar).not.toBeNull();
    expect(layout!.scrollbar!.position).toBe("absolute");
    expect(layout!.scrollbar!.right).toBeLessThanOrEqual(layout!.hostRight + 1);
    expect(layout!.scrollbar!.left).toBeLessThan(layout!.gridRight);
    // Nothing to scroll yet: the overlay is hidden and takes no pointer events.
    expect(layout!.scrollbar!.classes.split(/\s+/)).toContain("xterm-invisible");
    expect(layout!.scrollbar!.pointerEvents).toBe("none");

    // Add scrollback, then scroll: the overlay fades in over the grid.
    await typeUntilText(page, "seq 1 300 | sed 's/^/SCROLL-/'", "SCROLL-300");
    const box = await page.locator(".terminal-screen").boundingBox();
    if (box === null) throw new Error("the terminal has no box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -120);
    // `"xterm-invisible".includes("visible")` is true, so match the class token, not a substring, and
    // fail (not just wait out the budget) if the overlay never appears.
    await waitFor(
      "the scrollbar to fade in",
      async () =>
        (await terminalLayout(page))?.scrollbar?.classes.split(/\s+/).includes("xterm-visible") === true,
      budget(10_000),
    );

    // The pty was resized to the wider grid the fit produced.
    const shown = await terminalSize(page);
    const reported = (
      await runToFile(page, `stty size > ${join(dir, "wide-size.txt")}`, join(dir, "wide-size.txt"))
    ).trim();
    expect(reported).toBe(`${shown.rows} ${shown.cols}`);
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "another change's terminal is another pty",
  async () => {
    const first = await openTerminal(id);
    await runCommand(first.page, "pwd > first.txt", join(first.dir, "first.txt"), `${first.dir}\n`);

    const other = await openTerminal(second);
    await runCommand(other.page, "pwd > second.txt", join(other.dir, "second.txt"), `${other.dir}\n`);
    expect(await fileText(join(other.dir, "second.txt"))).toBe(`${other.dir}\n`);
    expect(await fileText(join(first.dir, "first.txt"))).toBe(`${first.dir}\n`);

    await first.page.close();
    await other.page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "a pane's environment is the user's, not the launcher's",
  async () => {
    const { page, dir } = await openTerminal(id);
    const out = join(dir, "pane-env.txt");
    const env = await runToFile(page, `env > ${out}`, out);
    // Line-anchored: the suite's own script text rides along in the environment, so a bare
    // substring would false-positive on it.
    const hasVar = (name: string): boolean => env.split("\n").some((line) => line.startsWith(`${name}=`));
    expect(hasVar("ELECTRON_RUN_AS_NODE")).toBe(false);
    expect(hasVar("CORVI_PORT")).toBe(false);
    expect(hasVar("CORVI_ROOT")).toBe(false);
    expect(hasVar("CORVI_CHANGE_ID")).toBe(true);
    expect(env).toContain(`CORVI_CHANGE_DIR=${dir}`);
    // The app log an extension's own errors are filed into, beside the pane's identity.
    expect(env).toContain(`CORVI_LOG=${join(tmp, "state", "corvi", "log")}`);
    // Corvi's Claude Code plugin, so any `claude` started in the pane reports to Corvi.
    expect(env).toContain(
      `CLAUDE_CODE_PLUGIN_DIRS=${join(import.meta.dir, "..", "..", "..", "..", "integrations", "claude")}`,
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "the context-menu setting also silences the terminal's own menu",
  async () => {
    const current = (await fetch(`${url}/api/settings`).then((response) => response.json())) as {
      file: Record<string, unknown>;
    };
    const write = (contextMenu: boolean): Promise<Response> =>
      fetch(`${url}/api/settings`, { method: "PUT", body: JSON.stringify({ ...current.file, contextMenu }) });
    try {
      await write(false);
      const { page } = await openTerminal(id);
      const box = await page.locator(".terminal-screen").boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.click(box!.x + 40, box!.y + 40, { button: "right" });
      await Bun.sleep(300); // room for a menu to open, which must not
      // The terminal's menu is the page's, and the page swallows the click before the handler runs.
      expect(await page.locator(".terminal-menu").count()).toBe(0);
      // The window tab's own menu follows the same setting, from the same capture-phase stopper.
      const tab = page.locator(".window-tab:not(.new)").first();
      await tab.waitFor({ timeout: 20_000 });
      await tab.click({ button: "right" });
      await Bun.sleep(300); // as above
      expect(await page.locator(".window-menu").count()).toBe(0);
      await page.close();
    } finally {
      await write(true);
    }
  },
  60_000,
);

/** Drop onto the terminal what a drag from a file manager (files) or another app (text) carries,
 * through the same events a person's drop fires. */
const dropOnTerminal = (
  page: Page,
  drop: {
    readonly files?: readonly { name: string; text?: string; bytes?: number }[];
    readonly text?: string;
  },
): Promise<void> =>
  page.evaluate((spec) => {
    const data = new DataTransfer();
    for (const file of spec.files ?? []) {
      const body = file.bytes === undefined ? [file.text ?? ""] : [new ArrayBuffer(file.bytes)];
      data.items.add(new File(body, file.name));
    }
    if (spec.text !== undefined) data.setData("text/plain", spec.text);
    const target = document.querySelector(".terminal-screen")!;
    for (const type of ["dragenter", "dragover", "drop"]) {
      target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    }
  }, drop);

const attachmentsOf = async (dir: string): Promise<string[]> =>
  (await readdir(join(dir, ".attachments")).catch(() => [] as string[])).sort();

test.skipIf(!usable)(
  "a file dropped beside the terminal is refused, and a text drag is left to the page",
  async () => {
    const { page } = await openTerminal(id);
    // `dispatchEvent` answers false when the event was cancelled: a cancelled file drop is one the
    // window does not navigate to (and the app does not hand to another program).
    const outcome = await page.evaluate(() => {
      const send = (type: string, data: DataTransfer): { cancelled: boolean; effect: string } => {
        const event = new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true });
        const cancelled = !document.querySelector(".sidebar")!.dispatchEvent(event);
        return { cancelled, effect: data.dropEffect };
      };
      const files = new DataTransfer();
      files.items.add(new File(["x"], "stray.txt"));
      const text = new DataTransfer();
      text.setData("text/plain", "words");
      return {
        fileOver: send("dragover", files),
        fileDrop: send("drop", files),
        textOver: send("dragover", text),
      };
    });
    expect(outcome.fileOver).toEqual({ cancelled: true, effect: "none" });
    expect(outcome.fileDrop.cancelled).toBe(true);
    expect(outcome.textOver.cancelled).toBe(false);
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a drop or paste that completes after a window switch types nothing into the new window",
  async () => {
    const { page, dir } = await openTerminal(dropSwitch);
    await typeUntilText(page, "echo SWITCH-READY", "SWITCH-READY");
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/terminal/attachments**", async (route) => {
      await held;
      await route.continue();
    });
    // A clipboard that answers only when told: the paste is asked for in the first window and its
    // text arrives after the switch.
    await page.evaluate(() => {
      const clip = { copied: "", answer: (): void => undefined };
      (window as unknown as { __clip: typeof clip }).__clip = clip;
      const text = new Promise<string>((resolve) => {
        clip.answer = () => resolve("LATE_CLIPBOARD_TEXT");
      });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            clip.copied = value;
          },
          readText: () => text,
        },
      });
    });
    await page.keyboard.press("Control+Shift+V");
    // Two uploads on their way, each its own drop.
    await dropOnTerminal(page, { files: [{ name: "late-one.txt", text: "ONE" }] });
    await dropOnTerminal(page, { files: [{ name: "late-two.txt", text: "TWO" }] });
    await page.locator(".terminal-transfer[role=status]").waitFor({ timeout: budget(10_000) });
    // A second window takes the pane while all three are still pending.
    const first = await page.locator(".terminal-screen").getAttribute("data-session");
    await page.locator(".change-tabs button.window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await until(
      async () => (await page.locator(".terminal-screen").getAttribute("data-session")) !== first,
      true,
      budget(20_000),
    );
    await awaitAttached(page);
    await page.evaluate(() => (window as unknown as { __clip: { answer: () => void } }).__clip.answer());
    release();
    // Each upload keeps its own offer: the second does not replace the first.
    const offers = page.locator(".terminal-transfer.failed");
    await until(async () => await offers.count(), 2, budget(15_000));
    expect(await offers.count()).toBe(2);
    expect(await offers.first().innerText()).toContain("nothing was pasted");
    expect(await attachmentsOf(dir)).toEqual(expect.arrayContaining(["late-one.txt", "late-two.txt"]));
    await Bun.sleep(300); // room for a late paste, which must not come
    const screen = await terminalText(page);
    expect(screen).not.toContain("late-");
    expect(screen).not.toContain("LATE_CLIPBOARD_TEXT");
    await offers.first().getByRole("button", { name: "Copy path" }).click();
    // Either upload may finish first; the first offer is whichever did.
    const late = [join(dir, ".attachments", "late-one.txt"), join(dir, ".attachments", "late-two.txt")];
    const copied = await poll(
      () => page.evaluate(() => (window as unknown as { __clip: { copied: string } }).__clip.copied),
      (path) => late.includes(path),
      budget(5_000),
    );
    expect(late).toContain(copied);
    expect(await offers.count()).toBe(1);
    await page.close();
  },
  90_000,
);

/** Whether the image layers hold a red pixel: the test images are solid red. */
const redPainted = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    for (const layer of document.querySelectorAll<HTMLCanvasElement>(
      ".terminal-screen canvas[class*='image']",
    )) {
      const context = layer.getContext("2d");
      if (!context || layer.width === 0 || layer.height === 0) continue;
      const pixels = context.getImageData(0, 0, layer.width, layer.height).data;
      for (let at = 0; at < pixels.length; at += 4) {
        if (pixels[at]! > 200 && pixels[at + 1]! < 50 && pixels[at + 3]! > 200) return true;
      }
    }
    return false;
  });

test.skipIf(!usable)(
  "kitty images come back when the window is shown again, for a program that redraws",
  async () => {
    const { page, dir } = await openTerminal(kittyReturn);
    // A stand-in for pi's fullscreen mode: it uploads an image once and, on every resize, deletes
    // its placements and places the image again by id — never uploading it a second time.
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGP4z8DwHxkzkC4AADxAH+HggXe0AAAAAElFTkSuQmCC";
    const script = join(dir, "kitty-redraw.sh");
    await Bun.write(
      script,
      [
        "place() { printf '\\033_Ga=d,d=a,q=2\\033\\\\'; printf '\\033[H\\033_Ga=p,i=9,c=4,r=2,C=1,q=2\\033\\\\'; }",
        "trap place WINCH",
        `printf '\\033[2J\\033[H\\033_Ga=T,f=100,q=2,C=1,c=4,r=2,i=9;${png}\\033\\\\'`,
        "printf '\\n\\n\\nKITTY-READY\\n'",
        "while :; do sleep 0.1; done",
        "",
      ].join("\n"),
    );
    await typeUntilText(page, `sh ${script}`, "KITTY-READY");
    await until(() => redPainted(page), true, budget(15_000));

    // Another window takes the pane, and the first comes back: its screen is replayed without the
    // image, and the program places it again from the upload the page kept.
    const first = await page.locator(".window-tab.current").getAttribute("data-window-id");
    await page.locator(".change-tabs button.window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await until(
      async () => (await page.locator(".window-tab.current").getAttribute("data-window-id")) !== first,
      true,
      budget(20_000),
    );
    await awaitAttached(page);
    await until(() => redPainted(page), false, budget(10_000));

    // The second window counts the resizes it is sent: it has no images, so coming back to it must
    // not nudge it the way the first is nudged.
    const counting = await page.locator(".window-tab.current").getAttribute("data-window-id");
    const winches = join(dir, "second-winches.txt");
    await typeUntilText(
      page,
      `sh -c 'trap "echo W >> ${winches}" WINCH; echo COUNTING; while :; do sleep 0.1; done'`,
      "COUNTING",
    );

    const show = async (window: string | null): Promise<void> => {
      await page.locator(`.window-tab[data-window-id="${window}"]`).click();
      await until(
        async () => (await page.locator(".terminal-screen").getAttribute("data-session")) === window,
        true,
        budget(20_000),
      );
      await awaitAttached(page);
    };
    await show(first);
    await until(() => redPainted(page), true, budget(15_000));
    await show(counting);
    await Bun.sleep(1000); // room for a resize to reach the program, which must not
    expect(await fileText(winches)).toBe("");
    await page.keyboard.press("Control+C");

    // Another change's page takes the place of this one — the pane is unmounted with it — and the
    // window is opened again by going back: the app keeps the uploads, not the pane.
    await show(first);
    await until(() => redPainted(page), true, budget(15_000));
    await page.evaluate(() => {
      (document.querySelector(".terminal-screen") as HTMLElement & { leftBehind?: boolean }).leftBehind =
        true;
    });
    await page.locator(".sidebar .entry.change", { hasText: second }).first().click();
    await until(async () => new URL(page.url()).pathname.includes(kittyReturn), false, budget(20_000));
    await page.goBack();
    await until(
      async () => (await page.locator(".terminal-screen").getAttribute("data-session")) === first,
      true,
      budget(20_000),
    );
    await awaitAttached(page);
    expect(
      await page.evaluate(
        () =>
          (document.querySelector(".terminal-screen") as (HTMLElement & { leftBehind?: boolean }) | null)
            ?.leftBehind === true,
      ),
    ).toBe(false);
    await until(() => redPainted(page), true, budget(15_000));
    await page.keyboard.press("Control+C");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "the cursor is a visible block, and a program that hid it does not keep it hidden",
  async () => {
    const { page } = await openTerminal(id);
    // Ready first: the attach's control frame shows the cursor, and a late one would undo the hide
    // this test sets up next.
    await typeUntilText(page, "echo CURSOR-READY", "CURSOR-READY");
    const options = await page.evaluate(() => {
      const term = (
        document.querySelector(".terminal-screen") as
          (HTMLElement & { corviTerminal?: BrowserTerminal }) | null
      )?.corviTerminal;
      return {
        style: term?.options.cursorStyle,
        inactive: term?.options.cursorInactiveStyle,
        blink: term?.options.cursorBlink,
        cursor: term?.options.theme?.cursor,
        background: term?.options.theme?.background,
      };
    });
    // A filled block in both focus states, blinking, in a colour that contrasts with the surface.
    expect(options.style).toBe("block");
    expect(options.inactive).toBe("block");
    expect(options.blink).toBe(true);
    expect(options.cursor).toBeTruthy();
    expect(options.cursor?.toLowerCase()).not.toBe("none");
    expect(options.cursor?.toLowerCase()).not.toBe(options.background?.toLowerCase());

    // A full-screen program hides the cursor (DECTCEM). The pane must show it again when the next
    // screen is replaid, or a plain shell after it would have no cursor at all. DECTCEM has no
    // public xterm API, so the probe reads xterm's own hidden flag — and pins that the path exists:
    // if a later xterm moves it, this says so instead of passing vacuously.
    const cursorHidden = async (): Promise<boolean> => {
      const hidden = await page.evaluate(() => {
        type Internals = { _core?: { coreService?: { isCursorHidden?: boolean } } };
        const term = (
          document.querySelector(".terminal-screen") as
            (HTMLElement & { corviTerminal?: BrowserTerminal & Internals }) | null
        )?.corviTerminal;
        return term?._core?.coreService?.isCursorHidden;
      });
      expect(typeof hidden).toBe("boolean");
      return hidden as boolean;
    };
    await page.evaluate(() => {
      const term = (
        document.querySelector(".terminal-screen") as
          (HTMLElement & { corviTerminal?: BrowserTerminal }) | null
      )?.corviTerminal;
      term?.write("\u001b[?25l");
    });
    await until(async () => (await cursorHidden()) === true, true, budget(10_000));

    // A new window and back: each attach replays through the pane's erase, which shows the cursor.
    const tabs = page.locator(".window-tab:not(.new)");
    const before = await tabs.count();
    await page.locator(".window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await until(() => tabs.count(), before + 1);
    await tabs.first().click();
    await until(async () => (await cursorHidden()) === false, true, budget(20_000));
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a static marker in a continuously-updating window survives a switch and a reconnect",
  async () => {
    const { page } = await openTerminal(live);
    const tabs = page.locator(".window-tab:not(.new)");
    await tabs.first().waitFor({ timeout: 15_000 });
    const liveId = await tabs.first().getAttribute("data-window-id");

    // A marker drawn once, then a loop that keeps the screen updating at a fixed position forever:
    // the screen never goes idle, so a page-side snapshot cadence would never run. The server's
    // screen is current regardless.
    await typeUntilText(
      page,
      "clear; printf '\\e[1;1HSRV-LIVE-MARKER'; while :; do printf '\\e[2;1HUPDATE-%d ' $RANDOM; sleep 0.02; done",
      "SRV-LIVE-MARKER",
    );
    await until(async () => (await terminalText(page)).includes("UPDATE-"), true, budget(10_000));

    // Switching to a new window and back must not lose the marker: it lives in the server's screen.
    await page.locator(".window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await until(() => tabs.count(), 2);
    await page.locator(`.window-tab[data-window-id="${liveId}"]`).click();
    await until(async () => (await terminalText(page)).includes("SRV-LIVE-MARKER"), true, budget(20_000));

    // A reconnecting page gets the same screen.
    await page.reload();
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await page.locator(".terminal-screen").click();
    await until(async () => (await terminalText(page)).includes("SRV-LIVE-MARKER"), true, budget(20_000));

    // Clean up: the loop is the foreground process of this shell.
    await page.keyboard.press("Control+C");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "the app keeps the terminal's font size in its cookie jar, and the pane uses the app's font",
  async () => {
    const { page } = await openTerminal(id);
    const fontOf = (): Promise<{ size: number; family: string }> =>
      page.evaluate(() => {
        const term = (
          document.querySelector(".terminal-screen") as
            (HTMLElement & { corviTerminal?: { options: { fontSize?: number; fontFamily?: string } } }) | null
        )?.corviTerminal;
        return { size: term?.options.fontSize ?? 0, family: term?.options.fontFamily ?? "" };
      });
    // The pane's chords are tested on its own page (packages/ui-terminal); this is the app's
    // wiring of what the pane reads: a cookie, so a restart on a new port keeps the size, and the
    // page's own monospace stack rather than the browser's default.
    const stack = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim(),
    );
    expect(stack).not.toBe("");
    expect((await fontOf()).family).toBe(stack);
    await page.locator(".terminal-screen").click();
    await page.keyboard.press("Control+Minus");
    await until(async () => (await fontOf()).size, 12, budget(5_000));
    await page.reload({ waitUntil: "domcontentloaded" });
    await until(async () => (await fontOf()).size, 12, budget(20_000));
    expect((await page.context().cookies()).find((c) => c.name === "corvi:terminal-font-size")?.value).toBe(
      "12",
    );
    await page.locator(".terminal-screen").click();
    await page.keyboard.press("Control+Digit0");
    await until(async () => (await fontOf()).size, 13, budget(5_000));
    await page.close();
  },
  60_000,
);
