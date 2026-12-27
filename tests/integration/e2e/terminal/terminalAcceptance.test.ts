import { test, expect, beforeAll, afterAll, afterEach } from "bun:test";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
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
} from "../../helpers.ts";
import { ensureHost } from "@corvi/terminal-host/node/host-client";
import { hostBuildId } from "@corvi/terminal-host/node/host-identity";

/**
 * The terminal's user-facing invariants, through a real browser. These are the seams the recent
 * regressions lived in and no test watched:
 *
 *  - the pty and the page agree on the grid, which is what makes wrapping and backspace line up;
 *  - a window is its own shell with its own screen, and that survives a reload and a restart;
 *  - a subagent's window is one of its change's windows, at the page's size;
 *  - a script's kept-open window freezes over its output, and the agent-status channel keeps the
 *    window strip honest.
 *
 * The subagent harness is a fake `pi` on PATH that execs a shell: the harness window here is only
 * a place to type `stty size`, and a real coding agent would neither run a shell nor be a geometry
 * probe. Each test uses its own change, so window records never leak between them.
 *
 * Skipped where the browser is missing, since the rest of Corvi works without it.
 */
const usable = await browserAvailable();
if (usable) await requireFreshWebBundle();

let tmp: string;
let browser: Browser;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
/** The fake harness's directory, kept on PATH for every server start — including the restart the
 * restore test does, which would otherwise hand a new host the real `pi`. */
let fakePath = "";

const fileText = (path: string): Promise<string> =>
  Bun.file(path)
    .text()
    .catch(() => "");

/** Wait until the pane's socket is attached to the window the page names: the pty is alive by then
 * and buffers input until the shell reads it, so a command typed afterwards cannot be lost. */
const awaitAttached = (page: Page): Promise<void> =>
  page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(60_000) }).then(() => undefined);

const startServer = async (port = 0): Promise<void> => {
  ({ server, url } = await startTestServer(tmp, {
    env: { CORVI_PORT: String(port), PATH: fakePath },
  }));
};

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("accept");
  // The fake harness a subagent window runs. It is found through PATH, which `serverEnv` hands to
  // the spawned server and therefore to the host it starts.
  const fakeBin = join(tmp, "bin");
  await mkdir(fakeBin, { recursive: true });
  const fakePi = join(fakeBin, "pi");
  await writeFile(fakePi, "#!/bin/sh\nexec /bin/sh\n");
  await chmod(fakePi, 0o755);
  fakePath = `${fakeBin}:${process.env.PATH ?? ""}`;
  // A reviewer profile that is turned on, in the default workspace: the shipped one is turned off,
  // and a workspace's file of that name is read before it.
  await mkdir(join(tmp, "workspaces", "default"), { recursive: true });
  await writeFile(
    join(tmp, "workspaces", "default", "reviewer.subagent.md"),
    "---\nlabel: Reviewer\nharness: pi\n---\nReview it.\n",
  );
  ({ server, url } = await startTestServer(tmp, { env: { PATH: fakePath } }));
  browser = await launchBrowser();
}, 120_000);

afterEach(async () => {
  await closePages(browser, "terminal-acceptance");
});

afterAll(async () => {
  if (!usable) return;
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

/** A change with one git repo, and the directory its terminals open in. */
const createChange = async (id: string): Promise<string> => {
  const repo = join(tmp, `repo-${id}`);
  await runSh(["git", "init", "-b", "main", repo]);
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id, checkouts: checkoutsOf([repo]) }),
  });
  expect(created.status).toBeLessThan(300);
  return join(tmp, "changes", id);
};

const openTerminal = async (change: string, page = "terminals"): Promise<Page> => {
  const found = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await found.goto(`${url}/changes/${change}/${page}`);
  // A window is opened, not implied: a change starts with none, and the terminal view attaches to
  // a window it has. Wait for the view to know which it is before deciding.
  if (page === "terminals") {
    await found.waitForFunction(
      () =>
        document.querySelector(".change-tabs [data-window-index]") !== null ||
        document.querySelector(".change-body.panel-full") !== null,
      null,
      { timeout: 20_000 },
    );
    if ((await found.locator(".change-tabs [data-window-index]").count()) === 0) {
      await openFirstWindow(found);
    }
  }
  await found.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
  await found.locator(".terminal-screen").click();
  await awaitAttached(found);
  return found;
};

/** The xterm instance the pane exposes on its host element: a WebGL canvas has no DOM text, and
 * the buffer is exactly what a snapshot is taken from. */
type BrowserTerminal = {
  buffer: {
    active: {
      length: number;
      cursorX: number;
      cursorY: number;
      getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
    };
  };
  cols: number;
  rows: number;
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

/** The grid xterm is showing: the pty's `stty size` has to match it. */
const terminalSize = (page: Page): Promise<{ cols: number; rows: number }> =>
  page.evaluate(() => {
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
    const term = element?.corviTerminal;
    return { cols: term?.cols ?? 0, rows: term?.rows ?? 0 };
  });

/** The shell's cursor, in the grid's own coordinates. */
const terminalCursor = (page: Page): Promise<{ x: number; y: number }> =>
  page.evaluate(() => {
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
    const term = element?.corviTerminal;
    return { x: term?.buffer.active.cursorX ?? 0, y: term?.buffer.active.cursorY ?? 0 };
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

/** Ask the shell under the page for its tty size. `guard` is a shell predicate the target window
 * alone satisfies, so a retry cannot be answered by another window's shell; the attach gate above
 * covers the socket, and the small retry covers the pane re-attaching to the subagent's window. */
const ptySize = async (page: Page, file: string, guard = ""): Promise<{ rows: number; cols: number }> => {
  await awaitAttached(page);
  const command = guard === "" ? `stty size > ${file}` : `[ ${guard} ] && stty size > ${file} || true`;
  let reported = "";
  for (let attempt = 0; attempt < 50 && !/^\d+ \d+$/.test(reported); attempt++) {
    // Clear any half-typed line first: a reconnect mid-command can drop the opening quote of a
    // guard and leave the shell at a `>` continuation, where the next retry would only pile on.
    await page.keyboard.press("Control+C");
    await page.keyboard.type(`${command}\n`);
    await Bun.sleep(200); // the retry's step
    reported = (await fileText(file)).trim();
  }
  if (!/^\d+ \d+$/.test(reported)) {
    throw new Error(
      `no tty size reported (saw ${JSON.stringify(reported)}; screen tail ${JSON.stringify((await terminalText(page)).slice(-300))})`,
    );
  }
  const [rows = 0, cols = 0] = reported.split(/\s+/).map(Number);
  return { rows, cols };
};

test.skipIf(!usable)(
  "a line wider than the terminal wraps at the grid, and backspace takes it back",
  async () => {
    const id = "ACC-WRAP";
    await createChange(id);
    const page = await openTerminal(id);
    // Readiness: the prompt is printed and the cursor sits still at it.
    await typeUntilText(page, "echo WRAP-READY", "WRAP-READY");
    let before = await terminalCursor(page);
    await waitFor(
      "the cursor to rest at the prompt",
      async () => {
        const last = before;
        before = await terminalCursor(page);
        return last.x === before.x && last.y === before.y;
      },
      budget(30_000),
      // Between two looks: a prompt that is on its way arrives in less.
      200,
    );

    const { cols } = await terminalSize(page);
    const x0 = before.x;
    const y0 = before.y;
    // Exactly to the end of the row and five characters past it: the tail must land on the next row
    // if the shell's width is the grid's.
    const tail = "TAILZ";
    const line = "Q".repeat(cols - x0 + 5 - tail.length) + tail;
    await page.keyboard.type(line);
    await until(async () => (await terminalText(page)).includes(tail), true, budget(10_000));
    // The cursor reaches the next row at the cell the grid says; a pty at another width lands
    // somewhere else (or leaves the tail mid-row), which is exactly the 80x24 mismatch.
    const expected = { x: 5, y: y0 + 1 };
    await until(
      () => terminalCursor(page).then((c) => `${c.x},${c.y}`),
      `${expected.x},${expected.y}`,
      budget(10_000),
    );
    expect(await terminalCursor(page)).toEqual(expected);

    // Backspace removes the wrapped tail and returns the cursor to the exact cell the grid implies:
    // the line ends at the right margin, which zsh reports as the start of the row below.
    for (let i = 0; i < tail.length; i++) await page.keyboard.press("Backspace");
    await until(async () => (await terminalText(page)).includes(tail), false, budget(10_000));
    await until(() => terminalCursor(page).then((c) => `${c.x},${c.y}`), `0,${y0 + 1}`, budget(10_000));
    await page.keyboard.press("Control+C");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "each window keeps its own shell and its own screen across a reload and a restart",
  async () => {
    const id = "ACC-RESTORE";
    const dir = await createChange(id);
    const page = await openTerminal(id);
    const tabs = page.locator(".window-tab:not(.new)");
    await tabs.first().waitFor({ timeout: 15_000 });
    // The first window's id: a window opened later leads the row, so the position is not a name.
    const firstId = await tabs.first().getAttribute("data-window-id");

    // Window 1: its own shell, with a variable only it has, and a distinctive screen.
    const marker = join(dir, "win-set.txt");
    await runCommand(page, `export WIN_ONE=yes; echo "$WIN_ONE" > ${marker}`, marker, "yes\n");
    await typeUntilText(page, "seq -f 'W1-DEEP-%g' 1 80", "W1-DEEP-80");

    // A second window is its own shell, showing its own screen. The pane reconnects to it when the
    // active window changes; wait for the switch (window 1's marker leaves the screen) before
    // typing, or the keystrokes land in window 1 and the test retries into the void.
    await page.locator(".window-tab.new").click();
    await page.waitForSelector(".new-terminal-dialog[open]");
    await page.keyboard.press("1");
    await page.waitForSelector(".new-terminal-dialog[open]", { state: "detached" });
    await until(() => tabs.count(), 2);
    await until(async () => (await terminalText(page)).includes("W1-DEEP-80"), false, budget(20_000));
    await typeUntilText(page, "seq -f 'W2-DEEP-%g' 1 80", "W2-DEEP-80");
    const second = await terminalText(page);
    expect(second).toContain("W2-DEEP-80");
    expect(second).not.toContain("W1-DEEP-80");

    // Reload: the active window (2) restores its own screen, and
    // window 1 restores its own when selected again.
    await page.reload();
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await page.locator(".terminal-screen").click();
    await until(async () => (await terminalText(page)).includes("W2-DEEP-80"), true, budget(20_000));
    expect(await terminalText(page)).not.toContain("W1-DEEP-80");

    const secondId = await page
      .locator(`.window-tab:not(.new):not([data-window-id="${firstId}"])`)
      .getAttribute("data-window-id");
    await page.locator(`.window-tab[data-window-id="${firstId}"]`).click();
    await until(async () => (await terminalText(page)).includes("W1-DEEP-80"), true, budget(20_000));
    expect(await terminalText(page)).not.toContain("W2-DEEP-80");

    // A server restart adopts the host and its shells; the page reconnects without a reload.
    const port = Number(new URL(url).port);
    server.kill();
    await server.exited;
    await startServer(port);
    await page.reload();
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await page.locator(".terminal-screen").click();
    await until(async () => (await terminalText(page)).includes("W1-DEEP-80"), true, budget(20_000));
    // The variable is re-read from the adopted shell, not merely the screen: the restart must not
    // have silently started a fresh shell behind the same window.
    const survived = join(dir, "win-survived.txt");
    await runCommand(page, `echo "$WIN_ONE" > ${survived}`, survived, "yes\n");
    expect(await fileText(survived)).toBe("yes\n");
    await page.locator(`.window-tab[data-window-id="${secondId}"]`).click();
    await until(async () => (await terminalText(page)).includes("W2-DEEP-80"), true, budget(20_000));
    expect(await terminalText(page)).not.toContain("W1-DEEP-80");
    await page.close();
  },
  180_000,
);

test.skipIf(!usable)(
  "switching directly between two change terminal pages attaches the second",
  async () => {
    const firstId = "ACC-SWITCH-A";
    const secondId = "ACC-SWITCH-B";
    await createChange(firstId);
    await createChange(secondId);

    const page = await openTerminal(firstId);
    await typeUntilText(page, "echo SWITCH_A_MARK", "SWITCH_A_MARK");

    // Give the second change its own terminal window without using the page we are testing for the
    // switch. Closing this setup page only detaches it; the shell and screen stay warm in the host.
    const setup = await openTerminal(secondId);
    await typeUntilText(setup, "echo SWITCH_B_MARK", "SWITCH_B_MARK");
    await setup.close();

    // The page is still on A's terminal. Click B's activity icon in the sidebar, which opens its
    // window: a direct terminal-page to terminal-page navigation, no reload and no intermediate
    // page.
    const secondGroup = page.locator(".sidebar .change-entry", { hasText: secondId });
    const secondWindow = secondGroup.locator(".activity");
    await secondWindow.waitFor({ timeout: budget(20_000) });
    await secondWindow.click();
    await page.waitForURL(`**/changes/${secondId}/terminals`, { timeout: budget(20_000) });
    await until(async () => (await terminalText(page)).includes("SWITCH_B_MARK"), true, budget(20_000));
    expect(await terminalText(page)).not.toContain("SWITCH_A_MARK");
    // The pane is not stranded on the pre-URL hint after the switch.
    expect(await page.locator(".terminal-status", { hasText: "starting terminal…" }).count()).toBe(0);
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "a hidden terminal stays attached under a full-page view and back",
  async () => {
    const id = "ACC-HIDDEN";
    await createChange(id);
    const terminalRequests: string[] = [];
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === `/api/changes/${id}/terminal`)
        terminalRequests.push(request.url());
    });
    await page.goto(`${url}/changes/${id}/terminals`);
    // The pane attaches to a window, so the window comes first: opened from the "+" on the empty
    // terminal view, the way a person opens it.
    await openFirstWindow(page);
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await page.locator(".terminal-screen").click();
    await awaitAttached(page);
    await typeUntilText(page, "echo HIDDEN_MARK", "HIDDEN_MARK");
    // The initial page settling can ask for the URL more than once (availability/owner settling);
    // this test pins the hidden-pane property: Changes and back must add no further request.
    const before = terminalRequests.length;
    expect(before).toBeGreaterThanOrEqual(1);

    // The same change's Files view takes the whole page, hiding the terminal pane, and the
    // sidebar's entry comes back to the terminal alone. Neither may clear the URL and reconnect.
    const group = page.locator(".sidebar .change-entry", { hasText: id });
    await page.locator('.tool-strip .tool-tab[title="Files"]').click();
    await page.waitForURL(`**/changes/${id}/review`, { timeout: budget(20_000) });
    await page.locator(".change-main[hidden]").waitFor({ state: "attached", timeout: budget(10_000) });
    await group.locator(".activity").click();
    await page.waitForURL(`**/changes/${id}/terminals`, { timeout: budget(20_000) });
    await awaitAttached(page);
    await until(async () => (await terminalText(page)).includes("HIDDEN_MARK"), true, budget(20_000));
    await Bun.sleep(300); // room for another request, which must not go out
    expect(terminalRequests).toHaveLength(before);
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "a subagent window is the size the page shows",
  async () => {
    const id = "ACC-SUB";
    await createChange(id);
    const created = await fetch(`${url}/api/changes/${id}/subagents`, {
      method: "POST",
      body: JSON.stringify({ profile: "workspace:reviewer", prompt: "geometry" }),
    });
    expect(created.status).toBe(201);

    const page = await openTerminal(id);
    // A subagent's window is a window of its change, labelled from the subagent: the strip selects
    // it like any other, and the pane then attaches to that shell.
    const subagentTab = page.locator(".window-tab:not(.new)", { hasText: "Reviewer" });
    await subagentTab.first().waitFor({ timeout: 15_000 });
    await subagentTab.first().click();
    // Prove the shell under the pane answers before typing the long guarded command, or a mid-type
    // reconnect could split it.
    await typeUntilText(page, "echo SUB-READY", "SUB-READY");

    // The guard is the subagent window's own environment: only its shell can answer.
    const size = await ptySize(page, join(tmp, "subagent-size.txt"), '-n "$CORVI_SUBAGENT_ID"');
    expect(size).toEqual(await terminalSize(page));
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "a script window freezes over its output, and its agent status shows",
  async () => {
    const id = "ACC-ACTION";
    await createChange(id);
    const written = await fetch(`${url}/api/files/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        root: { _tag: "workspace", workspace: "default" },
        file: "scripts/freeze-me.script.md",
        content:
          "---\nlabel: Freeze Me\ntarget: new\nkeepOpen: true\nnotify: true\n---\necho ACTION-FROZEN\n",
      }),
    });
    expect(written.status).toBe(200);

    const page = await openTerminal(id);
    const tabs = page.locator(".window-tab:not(.new)");
    // Run it from the change's Actions menu, the path a person takes: the window's scripts are
    // that menu's own entries.
    await page.locator(".change-bar .menu > button.actions").click();
    await page.locator(".menu-items button", { hasText: "Freeze Me" }).click();

    // The kept-open window stays in the strip, labelled from the script.
    const frozen = tabs.filter({ hasText: "Freeze Me" });
    await frozen.first().waitFor({ timeout: 20_000 });
    const frozenWindow = await frozen.first().getAttribute("data-window-id");
    // Its output is still there: the window did not vanish with the command.
    await frozen.first().click();
    await until(async () => (await terminalText(page)).includes("ACTION-FROZEN"), true, budget(20_000));
    // A kept-open window whose pty has ended says so in the pane, scoped to this terminal's shell:
    // the change's other shells are unaffected, and no reload or tab is promised as the fix.
    const gone = ((await page.locator(".terminal-gone").first().textContent()) ?? "")
      .replace(/\s+/g, " ")
      .trim();
    expect(gone).toBe("The shell in this terminal has ended. Other terminals in this change are unaffected.");

    // The agent-status channel, through the endpoint the CLI uses. It is a live fact about a
    // running process, so it is reported for the change's live shell — the frozen command window's
    // pty has ended, and a status for it is refused by design.
    const listing = (await (await fetch(`${url}/api/changes/${id}/terminal/windows`)).json()) as {
      id: string;
      label: string;
    }[];
    // The shell the change opened with: the window the script did not run in. It is found by id,
    // not by name — a window is named where its shell is, which says nothing about the script.
    const live = listing.find((entry) => entry.id !== frozenWindow);
    expect(live).toBeDefined();
    const { client } = await ensureHost({
      socket: join(tmp, "state", "corvi", "host.sock"),
      checkout: process.cwd(),
      buildId: hostBuildId(),
    });
    const incarnation = (await client.list()).find((entry) => entry.id === live!.id)?.incarnation;
    client.close();
    expect(incarnation).toBeDefined();
    const reported = await fetch(`${url}/api/terminals/status`, {
      method: "POST",
      body: JSON.stringify({
        sessionId: live!.id,
        incarnation,
        status: "working",
        name: "pi",
        sessionName: "orders-api",
      }),
    });
    expect(reported.ok).toBe(true);
    // The watcher pushes the window list when the presented facts change; the strip then names the
    // session the agent gave.
    await until(async () => (await tabs.filter({ hasText: "orders-api" }).count()) > 0, true, budget(20_000));
    await page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "a notified script with keepOpen: false closes its window and tells you, and the notice opens the change",
  async () => {
    const id = "ACC-CLOSES";
    await createChange(id);
    const written = await fetch(`${url}/api/files/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        root: { _tag: "workspace", workspace: "default" },
        file: "scripts/close-me.script.md",
        content: "---\nlabel: Close Me\ntarget: new\nkeepOpen: false\nnotify: true\n---\nsleep 3\n",
      }),
    });
    expect(written.status).toBe(200);

    const page = await openTerminal(id);
    await page.locator(".change-bar .menu > button.actions").click();
    await page.locator(".menu-items button", { hasText: "Close Me" }).click();
    const tab = page.locator(".window-tab:not(.new)", { hasText: "Close Me" });
    await tab.waitFor({ timeout: 20_000 });
    // Looking straight at it: the window goes, so its end is told all the same.
    await tab.click();

    const toast = page.locator(".toast", { hasText: "Close Me" });
    await toast.waitFor({ timeout: 20_000 });
    expect(await toast.textContent()).toContain("finished with exit code 0");

    // The click opens the change and asks for no window, whether or not the tabs have caught up.
    const actions: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/terminal/windows"))
        actions.push(request.postData() ?? "");
    });
    await toast.click();
    await Bun.sleep(1_000); // room for a window action, which must not go out
    expect(actions).toEqual([]);
    await until(() => tab.count(), 0, budget(10_000));
    expect(await page.locator(".error-banner").count()).toBe(0);
    await page.close();
  },
  120_000,
);
