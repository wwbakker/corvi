import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { browserAvailable, closePages, launchBrowser, watchPage } from "@corvi/test-support/browser";
import { testTempDir } from "@corvi/test-support/temp";
import { budget, poll, until, waitFor } from "@corvi/test-support/wait";
import { ensureHost } from "@corvi/terminal-host/node/host-client";
import { hostBuildId } from "@corvi/terminal-host/node/host-identity";

/**
 * The terminal pane through a real browser, on its own test page: one `TerminalPane` attached to a
 * host session, served by `test/page/server.ts` under Node with the real host and session bridge
 * of `@corvi/terminals`, and no Corvi server. What the pane does with a person's gestures — the
 * keys, mouse, clipboard, drops, menu, find, links, images and fonts — and how it reattaches.
 * Windows, tabs and the app around the pane are tested in `tests/integration/e2e/terminal/`.
 *
 * The terminal is a canvas, so the tests assert what a command *did* (a file) or what the xterm
 * buffer holds, read through the seam the pane sets on its host element. A command is typed only
 * once the pane's socket is attached: the pty buffers input until the shell reads it, so the line
 * cannot be lost and a retry cannot run it twice.
 *
 * Skipped where the browser is missing.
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

/** The xterm buffer, read through the seam the pane sets on its host element: the WebGL canvas
 * has no DOM text to read, and the buffer is exactly what a snapshot is taken from. */
type BrowserTerminal = {
  buffer: {
    active: {
      length: number;
      getLine(y: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined;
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
/** What the test of the widths needs of it. */
type CountedTerminal = {
  readonly buffer: { readonly active: { readonly cursorX: number } };
  write(data: string, parsed: () => void): void;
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
/** The buffer's logical lines: a row xterm soft-wrapped onto the next is joined back to it, so a
 * long command's echo reads as one line however narrow the pane. */
const terminalLines = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
    const term = element?.corviTerminal;
    if (!term) return [];
    const buffer = term.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < buffer.length; y++) {
      const row = buffer.getLine(y);
      // A wrapped row is full width, so only the last row of a logical line is trimmed.
      const next = buffer.getLine(y + 1);
      const text = row?.translateToString(!next?.isWrapped) ?? "";
      if (row?.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines;
  });
const terminalLength = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
    return element?.corviTerminal?.buffer.active.length ?? 0;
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
const terminalSelection = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
    return element?.corviTerminal?.getSelection() ?? "";
  });
const terminalFontSize = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
    return element?.corviTerminal?.options.fontSize ?? 0;
  });
/** The raw-mode probe a mouse test types into a shell. */
const mouseProbe = fileURLToPath(new URL("./fixtures/mouse-probe.mjs", import.meta.url));
/** `<tracking>:<encoding>` from the page's xterm. SGR (or SGR_PIXELS) reports travel through
 * `onData`; DEFAULT is the legacy binary path the pane forwards from `onBinary`. `mouseTrackingMode`
 * is public; `activeEncoding` is the private field the server's snapshot fix re-asserts. Its
 * service is `mouseStateService` in xterm 6.1 and `coreMouseService` before; a page that has
 * neither reads `unknown`, never a valid encoding, so a renamed field fails the wait rather than
 * passing as DEFAULT. */
const mouseState = (page: Page): Promise<string> =>
  page.evaluate(() => {
    type MouseService = { activeEncoding?: string };
    type Internals = {
      modes?: { mouseTrackingMode?: string };
      _core?: { mouseStateService?: MouseService; coreMouseService?: MouseService };
    };
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: Internals }) | null;
    const term = element?.corviTerminal;
    const service = term?._core?.mouseStateService ?? term?._core?.coreMouseService;
    return `${term?.modes?.mouseTrackingMode ?? "none"}:${service?.activeEncoding ?? "unknown"}`;
  });
/** The grid and the room it has in its host, inside the host's border; null while the grid drawn is
 * not yet the one the terminal was given. */
const verticalFit = (
  page: Page,
): Promise<{ readonly gridHeight: number; readonly room: number; readonly cellHeight: number } | null> =>
  page.evaluate(() => {
    type Internals = {
      rows: number;
      _core?: {
        screenElement?: HTMLElement;
        _renderService?: { dimensions?: { css?: { cell?: { height?: number } } } };
      };
    };
    const host = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: Internals }) | null;
    const term = host?.corviTerminal;
    const gridHeight = term?._core?.screenElement?.getBoundingClientRect().height;
    const cellHeight = term?._core?._renderService?.dimensions?.css?.cell?.height;
    if (!host || !term || gridHeight === undefined || cellHeight === undefined || cellHeight === 0)
      return null;
    if (Math.abs(gridHeight - term.rows * cellHeight) > 0.5) return null;
    return { gridHeight, room: host.clientHeight, cellHeight };
  });
/** The viewport point at the right edge of the rendered grid, once the fit has settled (the grid
 * width matches the terminal's own column count). Wheeling there lands on the last column, whose
 * X10 byte is `32 + col >= 0x80` on any grid wider than 96 columns; a stale or not-yet-fitted grid
 * would put the wheel somewhere else. */
const pointAtGridRight = (page: Page): Promise<{ x: number; y: number } | null> =>
  page.evaluate(() => {
    type Internals = {
      cols?: number;
      _core?: {
        screenElement?: HTMLElement;
        _renderService?: { dimensions?: { css?: { cell?: { width?: number } } } };
      };
    };
    const term = (
      document.querySelector(".terminal-screen") as (HTMLElement & { corviTerminal?: Internals }) | null
    )?.corviTerminal;
    const rect = term?._core?.screenElement?.getBoundingClientRect();
    const cellWidth = term?._core?._renderService?.dimensions?.css?.cell?.width;
    if (term?.cols === undefined || rect === undefined || cellWidth === undefined || rect.width === 0)
      return null;
    if (Math.abs(rect.width - term.cols * cellWidth) > 1) return null; // the fit has not settled
    return { x: rect.left + rect.width - 1, y: rect.top + rect.height / 2 };
  });
/** The viewport point of the first cell of `needle` in the buffer, or null when it is not on screen.
 * The linkifier maps a mousemove to a buffer cell, so hovering that point is what shows a link.
 * The string index is treated as a column (`indexOf`), so this assumes no wide characters before
 * the match — true for the ASCII URLs the tests use. */
const hoverPointFor = (page: Page, needle: string): Promise<{ x: number; y: number } | null> =>
  page.evaluate((text: string) => {
    type Internals = {
      rows?: number;
      buffer?: {
        active: {
          length: number;
          baseY: number;
          getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
        };
      };
      _core?: {
        screenElement?: HTMLElement;
        _renderService?: { dimensions?: { css?: { cell?: { width?: number; height?: number } } } };
      };
    };
    const term = (
      document.querySelector(".terminal-screen") as (HTMLElement & { corviTerminal?: Internals }) | null
    )?.corviTerminal;
    const grid = term?._core?.screenElement;
    const cell = term?._core?._renderService?.dimensions?.css?.cell;
    if (!term?.buffer || !grid || !cell || cell.width === undefined || cell.height === undefined) return null;
    const buffer = term.buffer.active;
    for (let y = 0; y < buffer.length; y++) {
      const line = buffer.getLine(y)?.translateToString(true) ?? "";
      const at = line.indexOf(text);
      if (at === -1) continue;
      const row = y - buffer.baseY;
      if (row < 0 || (term.rows !== undefined && row >= term.rows)) continue; // off the viewport
      const rect = grid.getBoundingClientRect();
      return { x: rect.left + (at + 0.5) * cell.width, y: rect.top + (row + 0.5) * cell.height };
    }
    return null;
  }, needle);
/** Wait until the shell's next prompt has enabled bracketed paste. A command that just finished has
 * printed its output but not necessarily redrawn the prompt's DEC mode yet; pasting before that
 * would send the text unbracketed and the shell would run it. */
const awaitBracketedPaste = (page: Page): Promise<void> =>
  waitFor(
    "bracketed paste",
    () =>
      page.evaluate(() => {
        type Internals = { modes?: { bracketedPasteMode?: boolean } };
        const term = (
          document.querySelector(".terminal-screen") as (HTMLElement & { corviTerminal?: Internals }) | null
        )?.corviTerminal;
        return term?.modes?.bracketedPasteMode === true;
      }),
    budget(10_000),
  );
/** Select the first occurrence of `needle` in the buffer without disturbing the focus. */
const selectInTerminal = async (page: Page, needle: string): Promise<void> => {
  await page.evaluate((text) => {
    const element = document.querySelector(".terminal-screen") as
      (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
    const term = element?.corviTerminal;
    if (!term) return;
    const buffer = term.buffer.active;
    for (let y = 0; y < buffer.length; y++) {
      const line = buffer.getLine(y)?.translateToString(true) ?? "";
      const at = line.indexOf(text);
      if (at !== -1) {
        term.select(at, y, text.length);
        term.focus();
        return;
      }
    }
  }, needle);
};

/** Type one command on a cleared prompt line and wait for its output to appear on the screen, not merely be echoed: the
 * needle must be on a line that does not also hold the typed command, since `echo X` echoes X before
 * the shell prints it. Lines are read unwrapped, so a long command's echo still holds the whole command. */
const typeUntilText = async (page: Page, command: string, needle: string): Promise<void> => {
  await awaitAttached(page);
  // The tests share one shell: clear whatever an earlier test pasted onto its prompt line, which
  // would otherwise run glued to the front of this command.
  await page.keyboard.press("Control+U");
  await page.keyboard.type(`${command}\n`);
  const printed = (lines: string[]): boolean =>
    lines.some((line) => line.includes(needle) && !line.includes(command));
  const shown = await poll(() => terminalLines(page), printed, budget(30_000));
  if (!printed(shown)) {
    const tail = shown.join("\n").slice(-200);
    throw new Error(`the terminal never showed ${needle} (tail ${JSON.stringify(tail)})`);
  }
};

/** Put `text` on the system clipboard and paste it with the page's own chord (Ctrl+Shift+V), the
 * path a person takes, without depending on the browser's real clipboard. */
const pasteText = async (page: Page, text: string): Promise<void> => {
  await page.evaluate((clip: string) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => undefined, readText: async () => clip },
    });
  }, text);
  await page.keyboard.press("Control+Shift+V");
};

/** Print a URL in the terminal without the full URL appearing in the echoed command, and wait for
 * the next prompt so the output line has settled in the buffer before measuring its cell. */
const printUrl = async (page: Page, path: string): Promise<string> => {
  const url = `https://example.com/${path}`;
  await typeUntilText(page, `printf '%s%s\\n' 'https://example.com/' '${path}'`, url);
  await awaitBracketedPaste(page);
  return url;
};

/** Hover `url` until xterm's linkifier shows its tooltip, recomputing the cell coordinates on each
 * attempt so a prompt line scrolling the buffer after output never leaves the pointer on the wrong
 * row. Returns the coordinates where the tooltip appeared. */
const hoverLink = async (
  page: Page,
  url: string,
  check?: (tooltip: ReturnType<Page["locator"]>) => Promise<boolean>,
): Promise<{ x: number; y: number }> => {
  let lastPoint: { x: number; y: number } | null = null;
  await waitFor(
    "the link tooltip",
    async () => {
      const point = await hoverPointFor(page, url);
      if (point === null) return false;
      lastPoint = point;
      await page.mouse.move(point.x, point.y);
      const tooltip = page.locator(".terminal-link-tooltip").first();
      if ((await tooltip.count()) === 0 || !(await tooltip.isVisible())) return false;
      return check === undefined ? true : check(tooltip);
    },
    budget(15_000),
  );
  return lastPoint!;
};

/** Record what the page opens in place of opening it. */
const recordOpens = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as { __opened: string[] }).__opened = [];
    (window as unknown as { open: (u: string) => null }).open = (u: string) => {
      (window as unknown as { __opened: string[] }).__opened.push(u);
      return null;
    };
  });
const openedUrls = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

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

const usable = await browserAvailable();

/** The shared session most tests type into, as the app's tests share one change's window. */
const MAIN = "main";

let tmp: string;
let sessions: string;
let browser: Browser;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

/** Build the test page: the pane and its stand-in page (`test/page/main.tsx`), and the sheet. */
const buildPage = async (out: string): Promise<void> => {
  for (const [entry, naming] of [
    ["main.tsx", "page.js"],
    ["page.css", "page.css"],
  ] as const) {
    const built = await Bun.build({
      entrypoints: [fileURLToPath(new URL(`./page/${entry}`, import.meta.url))],
      outdir: out,
      target: "browser",
      naming,
      // React's development build, whose warnings and StrictMode checks the tests rely on.
      development: true,
    });
    if (!built.success) throw new AggregateError(built.logs, `the test page did not build (${entry})`);
  }
};

/** Start the test server under Node and read the URL it says it listens on. */
const startServer = async (): Promise<void> => {
  const bundle = join(tmp, "page");
  await buildPage(bundle);
  // An empty `.zshrc`, not an empty folder: zsh with no startup files at all runs
  // zsh-newuser-install, whose menu swallows the first key a test types into a fresh shell.
  await mkdir(join(tmp, "zdotdir"), { recursive: true });
  await Bun.write(join(tmp, "zdotdir", ".zshrc"), "");
  server = Bun.spawn(
    [
      "node",
      fileURLToPath(new URL("./page/server.ts", import.meta.url)),
      "--bundle",
      bundle,
      "--dir",
      sessions,
    ],
    {
      env: {
        ...process.env,
        XDG_STATE_HOME: join(tmp, "state"),
        // An empty zsh config, so a developer's own prompt and plugins stay out of the shell.
        ZDOTDIR: join(tmp, "zdotdir"),
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  void drainStderr(server.stderr as ReadableStream<Uint8Array>);
  const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let seen = "";
  const failed = (why: string): Error => new Error(`the test server ${why}:\n${seen}\n${serverErrors}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(failed("did not come up in time")), budget(30_000));
  });
  try {
    for (;;) {
      const listening = /pane test server on (http:\/\/127\.0\.0\.1:\d+)/.exec(seen)?.[1];
      if (listening !== undefined) {
        url = listening;
        break;
      }
      const { value, done } = await Promise.race([reader.read(), timeout]);
      if (done) {
        // Let the crash's last words reach `serverErrors` before they are quoted.
        await server.exited;
        await Bun.sleep(50);
        throw failed("exited before it was up");
      }
      seen += decoder.decode(value, { stream: true });
    }
  } finally {
    clearTimeout(timer);
  }
  reader.releaseLock();
};

/** The server's stderr, kept for a failure's message (and shown as it comes with
 * `CORVI_TEST_LOUD`). Read to the end so a chatty server never blocks on a full pipe. */
let serverErrors = "";
const drainStderr = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true });
    if (process.env.CORVI_TEST_LOUD) process.stderr.write(text);
    serverErrors = (serverErrors + text).slice(-8_000);
  }
};

/** Shut down the host the server started: it outlives the server, as the app's does. */
const stopHost = async (): Promise<void> => {
  const socket = join(tmp, "state", "corvi", "host.sock");
  // No socket means no host was started; asking for one would start it.
  if (!existsSync(socket)) return;
  const host = await ensureHost({ socket, checkout: process.cwd(), buildId: hostBuildId() })
    .then((result) => result.client)
    .catch(() => undefined);
  await host?.shutdown().catch(() => undefined);
  host?.close();
};

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("pane");
  sessions = join(tmp, "sessions");
  await startServer();
  browser = await launchBrowser();
}, 120_000);

/** The test's own connection to the host the server started, for the check after each test. */
let checker: Awaited<ReturnType<typeof ensureHost>>["client"] | undefined;

/** Ask the shared shell to run a command, by the host and not the page, and say whether it did. */
const promptRuns = async (): Promise<boolean> => {
  const socket = join(tmp, "state", "corvi", "host.sock");
  checker ??= (await ensureHost({ socket, checkout: process.cwd(), buildId: hostBuildId() })).client;
  const marker = join(tmp, `prompt-${++promptChecks}`);
  // Ctrl+U first: text a test left on the prompt line is not a leak (the next test clears it too).
  await checker.write(MAIN, `\x15 : > '${marker}'\r`);
  // The answer is the caller's to judge: a shell that does not run it is not this wait's failure.
  return waitFor("the shared shell to run a command", async () => existsSync(marker), budget(3_000)).then(
    () => true,
    () => false,
  );
};
let promptChecks = 0;

/** The tests share one shell (`MAIN`), so what one leaves in it is the next one's start. A test
 * that leaves it unable to run a command — an open quote's continuation prompt, a program still
 * reading the terminal — once made every later test type into that state, and they still passed.
 * This fails the test that left it so, and puts the shell back for the next one: Ctrl+C, and a
 * fresh shell when that is not enough. */
const requireCleanPrompt = async (): Promise<void> => {
  if (!started.has(MAIN) || (await promptRuns())) return;
  await checker?.write(MAIN, "\x03");
  if (!(await promptRuns())) {
    await checker?.kill(MAIN).catch(() => undefined);
    started.delete(MAIN);
  }
  throw new Error(
    "this test left the shared shell unable to run a command (an open quote, or a program still " +
      "reading the terminal): end what it started, or give it a session of its own",
  );
};

afterEach(async () => {
  await closePages(browser, "pane");
  if (usable) await requireCleanPrompt();
});

afterAll(async () => {
  if (!usable) return;
  checker?.close();
  await browser?.close();
  server?.kill();
  await server?.exited.catch(() => undefined);
  await stopHost();
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

const started = new Set<string>();

/** Start a session's shell the first time it is asked for: the server opens a host session in its
 * own directory, as a window's shell starts in its change's. */
const startSession = async (session: string): Promise<void> => {
  if (started.has(session)) return;
  const response = await fetch(`${url}/sessions?name=${encodeURIComponent(session)}`, { method: "POST" });
  if (!response.ok) throw new Error(`the session did not start: ${await response.text()}`);
  started.add(session);
};

/** Open the page on `session`, with its shell started. `options` are the test page's own
 * (`test/page/main.tsx`). */
const openTerminal = async (
  session: string,
  options: Readonly<Record<string, string>> = {},
): Promise<{ page: Page; dir: string }> => {
  await startSession(session);
  const page = watchPage(await browser.newPage({ viewport: { width: 1200, height: 800 } }));
  await page.goto(`${url}/?${new URLSearchParams({ session, ...options }).toString()}`);
  await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
  await page.locator(".terminal-screen").click();
  await awaitAttached(page);
  return { page, dir: join(sessions, session) };
};

/** What has the keyboard: the terminal, or else the focused element's class (`beside` is the test
 * page's field) or tag. */
const focused = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (element?.closest(".terminal-screen")) return "terminal";
    if (element?.closest(".terminal-find")) return "find";
    return element?.className || (element?.tagName.toLowerCase() ?? "");
  });

/** The test page's controls (`?controls=1`). Their clicks do not move the focus themselves. */
const pressControl = (
  page: Page,
  name: "Hide pane" | "Show pane" | "Request focus" | "Larger elsewhere" | "Switch session",
): Promise<void> => page.getByRole("button", { name, exact: true }).click();

/** Open the page while the server keeps its socket connecting, with the keyboard in the pane. */
const openConnecting = async (
  session: string,
  options: Readonly<Record<string, string>> = {},
): Promise<Page> => {
  const page = watchPage(await browser.newPage({ viewport: { width: 1200, height: 800 } }));
  await page.goto(`${url}/?${new URLSearchParams({ session, ...options }).toString()}`);
  await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
  await until(() => focused(page), "terminal", budget(5_000));
  expect(await page.locator(".terminal-screen[data-attached]").count()).toBe(0);
  return page;
};

const sockets = async (action: "hold" | "release"): Promise<void> => {
  const response = await fetch(`${url}/sockets/${action}`, { method: "POST" });
  expect(response.ok).toBe(true);
};

test.skipIf(!usable)(
  "what is typed while the pane still connects reaches the shell, whole and in order",
  async () => {
    await startSession("early");
    await sockets("hold");
    try {
      const page = await openConnecting("early");
      await page.keyboard.type("echo typed early > early.txt\n");
      await sockets("release");
      await until(() => fileText(join(sessions, "early", "early.txt")), "typed early\n", budget(60_000));
      await page.close();
    } finally {
      await sockets("release");
    }
  },
  90_000,
);

test.skipIf(!usable)(
  "what is typed before the pane knows its session reaches it once it is named",
  async () => {
    await startSession("named-late");
    await sockets("hold");
    try {
      const page = await openConnecting("named-late", { unnamed: "1" });
      await page.keyboard.type("echo typed ");
      await pressControl(page, "Switch session");
      await page.locator('.terminal-screen[data-session="named-late"]').waitFor({ timeout: budget(5_000) });
      await page.keyboard.type("early > early.txt\n");
      await sockets("release");
      await until(() => fileText(join(sessions, "named-late", "early.txt")), "typed early\n", budget(60_000));
      await page.close();
    } finally {
      await sockets("release");
    }
  },
  90_000,
);

test.skipIf(!usable)(
  "what was typed reaches a pane that is named while it is hidden, and no other",
  async () => {
    const [named, other] = ["named-hidden", "shown-instead"];
    await startSession(named);
    await startSession(other);
    const typed = async (file: string, shown: string): Promise<Page> => {
      await sockets("hold");
      const page = await openConnecting(named, { unnamed: "1", controls: "1", other });
      await page.keyboard.type(`echo typed early > ${file}\n`);
      await pressControl(page, "Hide pane");
      await pressControl(page, "Switch session");
      if (shown === other) await pressControl(page, "Switch session");
      await page
        .locator(`.terminal-screen[data-session="${shown}"]`)
        .waitFor({ state: "attached", timeout: budget(5_000) });
      await pressControl(page, "Show pane");
      await sockets("release");
      return page;
    };
    try {
      const kept = await typed("kept.txt", named);
      await until(() => fileText(join(sessions, named, "kept.txt")), "typed early\n", budget(60_000));
      await kept.close();

      const page = await typed("leaked.txt", other);
      for (const session of [other, named]) {
        const dir = join(sessions, session);
        await runCommand(page, "echo after > after.txt", join(dir, "after.txt"), "after\n");
        expect(await fileText(join(dir, "leaked.txt"))).toBe("");
        await pressControl(page, "Switch session");
      }
      await page.close();
    } finally {
      await sockets("release");
    }
  },
  120_000,
);

test.skipIf(!usable)(
  "what was typed for a session that never connected does not reach the one switched to, nor itself later",
  async () => {
    const [left, shown] = ["left-early", "switched-to"];
    await startSession(left);
    await startSession(shown);
    await sockets("hold");
    try {
      const page = await openConnecting(left, { other: shown });
      await page.keyboard.type("echo leaked > leaked.txt\n");
      await pressControl(page, "Switch session");
      await sockets("release");
      // Each shell runs what is typed after it attached, so anything sent before has run by then.
      for (const session of [shown, left]) {
        const dir = join(sessions, session);
        await runCommand(page, "echo after > after.txt", join(dir, "after.txt"), "after\n");
        expect(await fileText(join(dir, "leaked.txt"))).toBe("");
        await pressControl(page, "Switch session");
      }
      await page.close();
    } finally {
      await sockets("release");
    }
  },
  90_000,
);

test.skipIf(!usable)(
  "a pane beside a form leaves the keyboard where it is until it is clicked",
  async () => {
    const { page } = await openTerminal(MAIN);
    // The same session beside a field that has the focus: attaching must not move it.
    await page.goto(`${url}/?session=${encodeURIComponent(MAIN)}&beside=form`);
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await awaitAttached(page);
    expect(await focused(page)).toBe("beside");
    await page.keyboard.type("an answer");
    expect(await page.locator("input.beside").inputValue()).toBe("an answer");
    // A click is how it is typed in.
    await page.locator(".terminal-screen").click();
    expect(await focused(page)).toBe("terminal");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a pane shown again takes the keyboard",
  async () => {
    const { page } = await openTerminal(MAIN, { controls: "1" });
    await pressControl(page, "Hide pane");
    await until(() => focused(page), "body", budget(5_000));
    await pressControl(page, "Show pane");
    await until(() => focused(page), "terminal", budget(5_000));
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a pane beside a form takes the keyboard only when asked, and a request made while it is hidden waits",
  async () => {
    const { page } = await openTerminal(MAIN, { beside: "form", controls: "1" });
    const field = page.locator("input.beside");
    await field.click();

    // Shown again with no request: the field keeps the keyboard.
    await pressControl(page, "Hide pane");
    await pressControl(page, "Show pane");
    await page.locator(".terminal-screen").waitFor({ state: "visible" });
    expect(await focused(page)).toBe("beside");

    // Asked while shown: at once.
    await pressControl(page, "Request focus");
    await until(() => focused(page), "terminal", budget(5_000));

    // Asked while hidden: once it is shown.
    await field.click();
    await pressControl(page, "Hide pane");
    await pressControl(page, "Request focus");
    expect(await focused(page)).toBe("beside");
    await pressControl(page, "Show pane");
    await until(() => focused(page), "terminal", budget(5_000));

    // The request was answered: showing the pane again does not answer it twice.
    await field.click();
    await pressControl(page, "Hide pane");
    await pressControl(page, "Show pane");
    await page.locator(".terminal-screen").waitFor({ state: "visible" });
    expect(await focused(page)).toBe("beside");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a focus request leaves an open find its keyboard, and is answered when find closes",
  async () => {
    const { page } = await openTerminal(MAIN, { beside: "form", controls: "1" });
    await page.keyboard.press("Control+KeyF");
    await until(() => focused(page), "find", budget(5_000));
    await pressControl(page, "Request focus");
    expect(await focused(page)).toBe("find");
    await page.keyboard.press("Escape");
    await until(() => focused(page), "terminal", budget(5_000));

    // Answered by then: it does not come back when the pane is next shown.
    await page.locator("input.beside").click();
    await pressControl(page, "Hide pane");
    await pressControl(page, "Show pane");
    await page.locator(".terminal-screen").waitFor({ state: "visible" });
    expect(await focused(page)).toBe("beside");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "the font-size chords resize the pty to the new grid",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    await typeUntilText(page, "echo FONT-SIZE-READY", "FONT-SIZE-READY");
    // Start from the default so the chord has somewhere to go.
    await page.locator(".terminal-screen").click();
    await page.keyboard.press("Control+Digit0");
    await until(() => terminalFontSize(page), 13, budget(5_000));
    const before = await terminalSize(page);

    // A smaller font is a larger grid; if the grid does not change the check below proves nothing.
    await page.keyboard.press("Control+Minus");
    await until(() => terminalFontSize(page), 12, budget(5_000));
    await until(
      async () => {
        const size = await terminalSize(page);
        return size.cols !== before.cols || size.rows !== before.rows;
      },
      true,
      budget(5_000),
    );
    await waitFor(
      "the resized grid to settle",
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
    const shown = await terminalSize(page);

    // The font change resizes the grid but not the host, so the ResizeObserver cannot tell the pty;
    // the chord path must send the new size itself or the shell keeps wrapping at the old width.
    const file = join(dir, "font-size-size.txt");
    let reported = "";
    for (let attempt = 0; attempt < 40 && reported !== `${shown.rows} ${shown.cols}`; attempt++) {
      await page.keyboard.type(`stty size > ${file}\n`);
      await Bun.sleep(200); // the retry's step
      reported = (await fileText(file)).trim();
    }
    expect(reported).toBe(`${shown.rows} ${shown.cols}`);
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a terminal open in two windows is taken over, not frozen",
  async () => {
    const first = await openTerminal(MAIN);
    const second = await openTerminal(MAIN);

    // The second attach supersedes the first: the second is attached, and the first is told the
    // terminal is open elsewhere instead of silently freezing on its last screen.
    await second.page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(30_000) });
    await first.page.waitForSelector(".terminal-detached", { timeout: budget(30_000) });
    expect(await first.page.locator(".terminal-screen[data-attached]").count()).toBe(0);

    // Detached is not ended: the pane says the terminal is open elsewhere and offers Take over,
    // and it does not claim the shell is gone.
    const note = ((await first.page.locator(".terminal-detached").textContent()) ?? "")
      .replace(/\s+/g, " ")
      .trim();
    expect(note).toContain("open in another window");
    expect(note).toContain("Take over");
    expect(await first.page.locator(".terminal-gone").count()).toBe(0);

    // Take over on the first: it re-attaches, and the second is the one detached now.
    await first.page.getByRole("button", { name: "Take over" }).click();
    await first.page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(30_000) });
    await second.page.waitForSelector(".terminal-detached", { timeout: budget(30_000) });

    await first.page.close();
    await second.page.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "closing the page detaches but keeps the shell",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    const exported = join(dir, "keep-exported.txt");
    // The checked file holds the variable's value, so a half-delivered retry cannot pass without the
    // export having run.
    await runCommand(page, `export CORVI_KEEP=yes; echo "$CORVI_KEEP" > ${exported}`, exported, "yes\n");
    await page.close();

    const again = watchPage(await browser.newPage({ viewport: { width: 1200, height: 800 } }));
    await again.goto(`${url}/?session=${MAIN}`);
    await again.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await again.locator(".terminal-screen").click();
    await runCommand(again, `echo "$CORVI_KEEP" > ${join(dir, "keep.txt")}`, join(dir, "keep.txt"), "yes\n");
    expect(await fileText(join(dir, "keep.txt"))).toBe("yes\n");
    await again.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "the server's screen survives a reload with its scrollback",
  async () => {
    const { page } = await openTerminal(MAIN);
    await typeUntilText(page, "seq 1 400 | sed 's/^/ROW-/'", "ROW-400");
    const before = await terminalLength(page);
    expect(before).toBeGreaterThan(100);

    // The screen belongs to the server; a reload asks for it again and gets it whole.
    await page.reload();
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await until(async () => (await terminalText(page)).includes("ROW-400"), true, budget(20_000));
    const restored = await terminalText(page);
    expect(restored).toContain("ROW-400");
    expect(restored).not.toContain("ROW-401");
    // Restored, not doubled.
    const after = await terminalLength(page);
    expect(after).toBeGreaterThan(100);
    expect(after).toBeLessThan(before + 50);
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a mouse wheel reaches a raw-mode program after a page reload (SGR)",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    const log = join(dir, "mouse-sgr.log");
    await page.keyboard.type(`node '${mouseProbe}' sgr '${log}' ${budget(90_000)}\n`);
    await waitFor(
      "the probe to be ready",
      async () => (await fileText(log)).includes("READY"),
      budget(20_000),
    );
    await until(() => mouseState(page), "drag:SGR", budget(15_000));

    const screen = page.locator(".terminal-screen");
    const wheel = async (): Promise<void> => {
      const box = await screen.boundingBox();
      if (box === null) throw new Error("the terminal has no box");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 120);
    };
    await wheel();
    await waitFor(
      "the wheel to reach the probe SGR-encoded",
      async () => /1b5b3c/.test(await fileText(log)),
      budget(10_000),
    );

    // The server's snapshot re-emits the tracking mode but the addon omits the encoding, so the
    // replay must put `?1006h` back or this wheel would not arrive SGR-encoded.
    await page.reload();
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await page.locator(".terminal-screen").click();
    await awaitAttached(page);
    await until(() => mouseState(page), "drag:SGR", budget(20_000));

    const before = ((await fileText(log)).match(/1b5b3c/g) ?? []).length;
    await wheel();
    await waitFor(
      "the wheel after the reload to reach the probe SGR-encoded",
      async () => ((await fileText(log)).match(/1b5b3c/g) ?? []).length > before,
      budget(10_000),
    );

    // Force xterm's own selection even while a mouse-aware program has tracking on: the gesture a
    // person uses to copy while pi runs (Shift+drag on Linux, Option+drag on macOS, where the pane
    // sets `macOptionClickForcesSelection`). A drag across the screen includes the command line the
    // snapshot restored, so the selection cannot come back empty by trimming blanks.
    const isMac = await page.evaluate(() => /mac/i.test(navigator.platform));
    const forceSelect = isMac ? "Alt" : "Shift";
    await page.keyboard.down(forceSelect);
    const selBox = await screen.boundingBox();
    if (selBox === null) throw new Error("the terminal has no box");
    // The screen's corners are rounded (docs/manual/interface.md), so the drag starts and ends
    // inside the curve: the gesture is "across the screen", and its ends do not have to be the
    // last pixels of a corner the surface does not have.
    const inset = 18;
    await page.mouse.move(selBox.x + inset, selBox.y + inset);
    await page.mouse.down();
    await page.mouse.move(selBox.x + selBox.width - inset, selBox.y + selBox.height - inset, {
      steps: 12,
    });
    await page.mouse.up();
    await page.keyboard.up(forceSelect);
    await waitFor(
      "a forced selection across the screen",
      async () => (await terminalSelection(page)).trim().length > 0,
      budget(10_000),
    );

    await page.keyboard.press("q");
    await waitFor("the probe to quit", async () => (await fileText(log)).includes("QUIT"), budget(10_000));
    await runCommand(
      page,
      `echo MOUSE-SGR-DONE > ${join(dir, "mouse-sgr-done.txt")}`,
      join(dir, "mouse-sgr-done.txt"),
      "MOUSE-SGR-DONE\n",
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a legacy DEFAULT-encoded mouse event reaches the pty through onBinary",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    const log = join(dir, "mouse-default.log");
    await page.keyboard.type(`node '${mouseProbe}' default '${log}' ${budget(90_000)}\n`);
    await waitFor(
      "the probe to be ready",
      async () => (await fileText(log)).includes("READY"),
      budget(20_000),
    );
    await until(() => mouseState(page), "drag:DEFAULT", budget(15_000));

    // A reload restores the tracking mode; with no `?1006h` set the snapshot must not invent one.
    await page.reload();
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await page.locator(".terminal-screen").click();
    await awaitAttached(page);
    await until(() => mouseState(page), "drag:DEFAULT", budget(20_000));

    // Aim at the right edge of the grid: the X10 x byte is `32 + col`, so the last column makes it
    // >= 0x80, the byte the old UTF-8 round-trip replaced with U+FFFD. The middle of the grid would
    // pass even with that corruption. `pointAtGridRight` only answers once the fit has settled, so
    // the wheel cannot land on a grid the page has not finished resizing to.
    await waitFor(
      "the terminal's settled grid",
      async () => (await pointAtGridRight(page)) !== null,
      budget(10_000),
    );
    const target = await pointAtGridRight(page);
    if (target === null) throw new Error("the terminal grid never settled");
    await page.mouse.move(target.x, target.y);
    await page.mouse.wheel(0, 120);
    // DEFAULT reports are `ESC [ M` plus the button, column and row bytes: what the pane has to
    // forward from `onBinary`. The reload's click reports too (at the centre), so look for a report
    // whose column byte is >= 0x80 — the wheel at the right edge — rather than the first one, and
    // assert no byte was replaced.
    const hasHighByteReport = (text: string): boolean =>
      [...text.matchAll(/1b5b4d([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/g)].some(
        (match) => parseInt(match[2]!, 16) >= 0x80,
      );
    await waitFor(
      "a high-byte X10 report to reach the probe",
      async () => hasHighByteReport(await fileText(log)),
      budget(10_000),
    );
    expect(await fileText(log)).not.toContain("efbfbd");

    await page.keyboard.press("q");
    await waitFor("the probe to quit", async () => (await fileText(log)).includes("QUIT"), budget(10_000));
    await runCommand(
      page,
      `echo MOUSE-DEFAULT-DONE > ${join(dir, "mouse-default-done.txt")}`,
      join(dir, "mouse-default-done.txt"),
      "MOUSE-DEFAULT-DONE\n",
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "the page draws the terminal menu, and find selects a match",
  async () => {
    const { page } = await openTerminal(MAIN);
    await typeUntilText(page, "echo https://example.com/marker", "example.com");

    const screen = page.locator(".terminal-screen");
    const box = await screen.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + 40, box!.y + 40, { button: "right" });
    const menu = page.locator(".terminal-menu");
    await menu.waitFor({ timeout: 10_000 });
    const items = await menu.locator("button").allInnerTexts();
    // A page that opens no tabs (this one) offers only the system's browser for a link.
    expect(items).toEqual([
      "Copy",
      "Paste",
      "Select all",
      "Clear",
      "Find",
      "Larger text",
      "Smaller text",
      "Reset text size",
      "Open in external browser",
    ]);

    await menu.locator("button", { hasText: "Find" }).click();
    const find = page.locator(".terminal-find input");
    await find.waitFor({ timeout: 5_000 });
    await find.fill("example.com");
    await find.press("Enter");
    await until(async () => (await terminalSelection(page)).trim() === "example.com", true, budget(10_000));
    await find.press("Escape");
    await until(() => page.locator(".terminal-find").count(), 0, budget(5_000));
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "the menu opens the selected URL in the external browser",
  async () => {
    const { page } = await openTerminal(MAIN);
    await typeUntilText(page, "echo https://example.com/open-me", "open-me");
    // Select the URL in the buffer, then ask the page's menu to open it. A dispatched contextmenu
    // (rather than a right click) keeps the selection intact.
    await page.evaluate(() => {
      const element = document.querySelector(".terminal-screen") as
        (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
      const term = element?.corviTerminal;
      if (!term) return;
      const buffer = term.buffer.active;
      for (let y = 0; y < buffer.length; y++) {
        const line = buffer.getLine(y)?.translateToString(true) ?? "";
        const at = line.indexOf("https://example.com/open-me");
        if (at !== -1) {
          term.select(at, y, "https://example.com/open-me".length);
          return;
        }
      }
    });
    await page.evaluate(() => {
      (window as unknown as { __opened: string[] }).__opened = [];
      (window as unknown as { open: (url: string) => null }).open = (url: string) => {
        (window as unknown as { __opened: string[] }).__opened.push(url);
        return null;
      };
    });
    await page.evaluate(() => {
      document
        .querySelector(".terminal-screen")
        ?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }),
        );
    });
    await page.locator(".terminal-menu").waitFor({ timeout: 10_000 });
    await page.locator(".terminal-menu button", { hasText: "Open in external browser" }).click();
    await until(
      async () => (await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened))[0],
      "https://example.com/open-me",
      budget(10_000),
    );
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a hovered link shows its URL and what a click does",
  async () => {
    const { page } = await openTerminal(MAIN);
    const url = await printUrl(page, "hover-me");
    // A page that says nothing about links: a click opens a window.
    const hint = "Click to open";
    // The linkifier registers the URL while the line is processed, and a tooltip that arrives
    // just before a repaint can go again; move onto the link until it shows with its whole text,
    // and read it in that same moment (a later `innerText` can auto-wait on a tooltip that has
    // already gone).
    let shownUrl = "";
    let shownHint = "";
    await hoverLink(page, url, async (tooltip) => {
      // The tooltip has a span for the URL and one for the hint; compare each whole, rather
      // than asking whether the URL is a substring of the text (any host could be before or
      // after it).
      shownUrl =
        (
          await tooltip
            .locator(".terminal-link-tooltip-url")
            .textContent()
            .catch(() => "")
        )?.trim() ?? "";
      shownHint =
        (
          await tooltip
            .locator(".terminal-link-tooltip-hint")
            .textContent()
            .catch(() => "")
        )?.trim() ?? "";
      return shownUrl === url && shownHint === hint;
    });
    expect(shownUrl).toBe(url);
    expect(shownHint).toBe(hint);

    // Leaving the link hides it.
    await page.mouse.move(5, 5);
    await waitFor(
      "the tooltip to hide",
      async () => (await page.locator(".terminal-link-tooltip").count()) === 0,
      budget(10_000),
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a click on a link opens it",
  async () => {
    const { page } = await openTerminal(MAIN);
    const url = await printUrl(page, "click-open");
    await recordOpens(page);
    // Wait until the linkifier has registered the URL at this cell before clicking it.
    const point = await hoverLink(page, url);
    await page.mouse.click(point.x, point.y);
    await until(async () => (await openedUrls(page))[0], url, budget(10_000));
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a hyperlink a program prints opens on a click, with no question first",
  async () => {
    const { page } = await openTerminal(MAIN);
    const url = "https://example.com/osc-target";
    // OSC 8: the text on screen is not the address. xterm's own handler asked whether the link
    // was dangerous, then opened an empty window the app refused.
    // The text is printed in two halves, so the typed command line never holds it whole.
    await typeUntilText(
      page,
      `printf '\\e]8;;${url}\\e\\\\%s%s\\e]8;;\\e\\\\\\n' 'OSC-LINK' '-TEXT'`,
      "OSC-LINK-TEXT",
    );
    await awaitBracketedPaste(page);
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    await recordOpens(page);
    const point = await hoverLink(page, "OSC-LINK-TEXT");
    await page.mouse.click(point.x, point.y);
    await until(async () => (await openedUrls(page))[0], url, budget(10_000));
    expect(asked).toEqual([]);
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a right click on a hovered link offers that link",
  async () => {
    const { page } = await openTerminal(MAIN);
    const url = await printUrl(page, "menu-on-link");
    await recordOpens(page);
    const point = await hoverLink(page, url);
    await page.mouse.click(point.x, point.y, { button: "right" });
    await page.locator(".terminal-menu").waitFor({ timeout: 10_000 });
    await page.locator(".terminal-menu button", { hasText: "Open in external browser" }).click();
    await until(async () => (await openedUrls(page))[0], url, budget(10_000));
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "opening the context menu clears the link tooltip",
  async () => {
    const { page } = await openTerminal(MAIN);
    const url = await printUrl(page, "tooltip-menu");
    await hoverLink(page, url);

    // A right click that does not move the pointer: the tooltip is cleared by the menu opening, not
    // by the pointer leaving the link.
    await page.evaluate(() => {
      document
        .querySelector(".terminal-screen")
        ?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }),
        );
    });
    await page.locator(".terminal-menu").waitFor({ timeout: 10_000 });
    await waitFor(
      "the tooltip to clear",
      async () => (await page.locator(".terminal-link-tooltip").count()) === 0,
      budget(5_000),
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "an emoji takes two columns, also one of several characters",
  async () => {
    const { page } = await openTerminal(MAIN);
    // Written to the page's terminal itself: a shell counts for itself how wide its line is.
    const columns = await page.evaluate(async () => {
      const term = (document.querySelector(".terminal-screen") as { corviTerminal?: CountedTerminal } | null)
        ?.corviTerminal;
      const taken: number[] = [];
      for (const text of ["a", "✅", "👍🏽", "👩‍🚀", "⚠️", "🫠"]) {
        await new Promise<void>((done) => term?.write(`\r${text}`, done));
        taken.push(term?.buffer.active.cursorX ?? 0);
      }
      return taken;
    });
    expect(columns).toEqual([1, 2, 2, 2, 2, 2]);
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a selection dragged past the output ends at its last non-empty cell",
  async () => {
    const { page } = await openTerminal(MAIN);
    await typeUntilText(page, "echo SELECT-ME", "SELECT-ME");
    const selection = await page.evaluate(() => {
      const element = document.querySelector(".terminal-screen") as
        (HTMLElement & { corviTerminal?: BrowserTerminal }) | null;
      const term = element?.corviTerminal;
      if (!term) return null;
      const buffer = term.buffer.active;
      let row = -1;
      for (let y = 0; y < buffer.length; y++) {
        if ((buffer.getLine(y)?.translateToString(true) ?? "") === "SELECT-ME") row = y;
      }
      if (row === -1) return null;
      // Drag the selection across the whole row, far past the end of the output: the highlight and the
      // copied text must stop at "ME", not carry the blank cells to the right.
      term.select(0, row, term.cols);
      return { row, text: term.getSelection(), end: term.getSelectionPosition()?.end };
    });
    expect(selection).not.toBeNull();
    expect(selection?.row).toBeGreaterThanOrEqual(0);
    // The highlight ends at the output's last cell, not in the blank cells after it; the text follows.
    expect(selection?.end).toEqual({ x: "SELECT-ME".length, y: selection!.row });
    expect(selection?.text).toBe("SELECT-ME");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "the copy and paste chords go through the system clipboard",
  async () => {
    const { page } = await openTerminal(MAIN);
    await typeUntilText(page, "echo CLIP_MARKER", "CLIP_MARKER");
    await page.evaluate(() => {
      const clip = { copied: "", pasted: "PASTED_FROM_CLIP" };
      (window as unknown as { __clip: typeof clip }).__clip = clip;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            clip.copied = text;
          },
          readText: async () => clip.pasted,
        },
      });
    });
    // Select, then copy with the page's chord (the shell keeps Ctrl+C).
    await selectInTerminal(page, "CLIP_MARKER");
    await page.keyboard.press("Control+Shift+C");
    await until(
      async () =>
        await page.evaluate(() => (window as unknown as { __clip: { copied: string } }).__clip.copied),
      "CLIP_MARKER",
      budget(10_000),
    );
    // The platform's command key copies too (Cmd on macOS, Super on Linux).
    await page.evaluate(() => {
      (window as unknown as { __clip: { copied: string } }).__clip.copied = "";
    });
    await page.keyboard.press("Meta+C");
    await until(
      async () =>
        await page.evaluate(() => (window as unknown as { __clip: { copied: string } }).__clip.copied),
      "CLIP_MARKER",
      budget(10_000),
    );
    // Paste with the page's chord: the shell echoes it back onto the screen.
    await page.keyboard.press("Control+Shift+V");
    await until(async () => (await terminalText(page)).includes("PASTED_FROM_CLIP"), true, budget(10_000));
    // And the command key pastes too.
    await page.evaluate(() => {
      (window as unknown as { __clip: { pasted: string } }).__clip.pasted = "META_PASTE";
    });
    await page.keyboard.press("Meta+V");
    await until(async () => (await terminalText(page)).includes("META_PASTE"), true, budget(10_000));
    // The Linux terminal convention — what a compositor's universal clipboard sends a window it
    // treats as a terminal: Ctrl+Insert copies, Shift+Insert pastes.
    await selectInTerminal(page, "CLIP_MARKER");
    await page.evaluate(() => {
      (window as unknown as { __clip: { copied: string } }).__clip.copied = "";
    });
    await page.keyboard.press("Control+Insert");
    await until(
      async () =>
        await page.evaluate(() => (window as unknown as { __clip: { copied: string } }).__clip.copied),
      "CLIP_MARKER",
      budget(10_000),
    );
    await page.evaluate(() => {
      (window as unknown as { __clip: { pasted: string } }).__clip.pasted = "INSERT_PASTE";
    });
    await page.keyboard.press("Shift+Insert");
    await until(async () => (await terminalText(page)).includes("INSERT_PASTE"), true, budget(10_000));
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "middle-click pastes the system clipboard",
  async () => {
    const { page } = await openTerminal(MAIN);
    await typeUntilText(page, "echo MID_MARKER", "MID_MARKER");
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async () => undefined, readText: async () => "MIDDLE_PASTE" },
      });
    });
    // Select text with the mouse first: Chromium on Linux makes it the primary selection, which it
    // would paste on the middle button's release beside the pane's own clipboard paste.
    const start = await hoverPointFor(page, "MID_MARKER");
    expect(start).not.toBeNull();
    await page.mouse.dblclick(start!.x, start!.y);
    await until(() => terminalSelection(page), "MID_MARKER", budget(10_000));
    const box = await page.locator(".terminal-screen").boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + 40, box!.y + 40, { button: "middle" });
    await until(async () => (await terminalText(page)).includes("MIDDLE_PASTE"), true, budget(10_000));
    // Only the clipboard reached the prompt: the selection was not pasted with it.
    const promptLine = (await terminalLines(page)).findLast((line) => line.includes("MIDDLE_PASTE"));
    expect(promptLine).toBeDefined();
    expect(promptLine).not.toContain("MID_MARKER");
    await page.keyboard.press("Control+U");
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a dropped file is stored with the change and its path pasted",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    await typeUntilText(page, "echo DROP-READY", "DROP-READY");
    await awaitBracketedPaste(page);
    await page.keyboard.type("cat ");
    await dropOnTerminal(page, { files: [{ name: "drop me.txt", text: "DROPPED-CONTENT" }] });
    // The stored copy's path, quoted for the shell, lands on the command line.
    await until(async () => (await terminalText(page)).includes("drop me.txt'"), true, budget(15_000));
    expect(await attachmentsOf(dir)).toContain("drop me.txt");
    const out = join(dir, "drop-out.txt");
    await page.keyboard.type("> drop-out.txt\n");
    await until(() => fileText(out), "DROPPED-CONTENT", budget(10_000));
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "dropped text is pasted as text",
  async () => {
    const { page } = await openTerminal(MAIN);
    await typeUntilText(page, "echo DROP-TEXT-READY", "DROP-TEXT-READY");
    await awaitBracketedPaste(page);
    await dropOnTerminal(page, { text: "DROPPED_TEXT_MARKER" });
    await until(async () => (await terminalText(page)).includes("DROPPED_TEXT_MARKER"), true, budget(10_000));
    await page.keyboard.press("Control+U");
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a large drop asks before uploading: declining uploads nothing, accepting pastes its path",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    await typeUntilText(page, "echo LARGE-READY", "LARGE-READY");
    await awaitBracketedPaste(page);
    const large = { files: [{ name: "huge.bin", bytes: 201 * 1024 * 1024 }] };
    const question = page.locator("dialog.large-upload[open]");

    await dropOnTerminal(page, large);
    await question.waitFor({ timeout: budget(10_000) });
    expect(await question.innerText()).toContain("huge.bin");
    expect(await question.innerText()).toContain("201 MB");
    await question.getByRole("button", { name: "Don't upload" }).click();
    await question.waitFor({ state: "detached", timeout: budget(10_000) });
    await Bun.sleep(500); // room for an upload to start, which must not
    expect(await attachmentsOf(dir)).not.toContain("huge.bin");
    expect(await page.locator(".terminal-transfer").count()).toBe(0);

    // Accepting sends it — for real: intercepting the request would make the browser hand its 201 MB
    // body to the test runner, which brings the browser down.
    await dropOnTerminal(page, large);
    await question.waitFor({ timeout: budget(10_000) });
    await question.getByRole("button", { name: "Upload", exact: true }).click();
    await until(async () => (await terminalText(page)).includes("huge.bin"), true, budget(30_000));
    expect(await attachmentsOf(dir)).toContain("huge.bin");
    await page.keyboard.press("Control+U");
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a dropped folder is refused and says so",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    await typeUntilText(page, "echo FOLDER-READY", "FOLDER-READY");
    const before = await attachmentsOf(dir);
    // A synthetic drop cannot carry a real directory: the entry API is what says one was dropped.
    await page.evaluate(() => {
      DataTransferItem.prototype.webkitGetAsEntry = function (this: DataTransferItem) {
        return { isDirectory: true, name: this.getAsFile()?.name ?? "" } as FileSystemEntry;
      };
    });
    await dropOnTerminal(page, { files: [{ name: "a-folder", text: "" }] });
    const refusal = page.locator(".terminal-transfer.failed");
    await refusal.waitFor({ timeout: budget(10_000) });
    expect(await refusal.innerText()).toContain("a-folder is a folder");
    expect(await attachmentsOf(dir)).toEqual(before);
    expect(await terminalText(page)).not.toContain("a-folder'");
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a failed upload says why and pastes nothing",
  async () => {
    const { page } = await openTerminal(MAIN);
    await typeUntilText(page, "echo FAIL-UPLOAD-READY", "FAIL-UPLOAD-READY");
    await page.route("**/terminal/attachments**", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "disk full" }),
      }),
    );
    await dropOnTerminal(page, { files: [{ name: "doomed.txt", text: "x" }] });
    const failure = page.locator(".terminal-transfer.failed");
    await failure.waitFor({ timeout: budget(10_000) });
    expect(await failure.innerText()).toContain("disk full");
    expect(await terminalText(page)).not.toContain("doomed.txt");
    await failure.getByRole("button", { name: "Dismiss" }).click();
    expect(await page.locator(".terminal-transfer").count()).toBe(0);
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a pasted image is stored with the change and its path pasted",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    await typeUntilText(page, "echo IMAGE-PASTE-READY", "IMAGE-PASTE-READY");
    await awaitBracketedPaste(page);
    const before = await attachmentsOf(dir);
    await page.evaluate(() => {
      const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async () => undefined,
          readText: async () => "",
          read: async () => [{ types: ["image/png"], getType: async () => png }],
        },
      });
    });
    await page.keyboard.press("Control+Shift+V");
    const added = async (): Promise<string | undefined> =>
      (await attachmentsOf(dir)).find((name) => !before.includes(name) && name.endsWith(".png"));
    await waitFor("the pasted image to be stored", async () => (await added()) !== undefined, budget(15_000));
    const stored = await added();
    expect(stored).toMatch(/^paste-\d{8}-\d{6}(-\d+)?\.png$/);
    await until(async () => (await terminalText(page)).includes(stored!), true, budget(10_000));
    await page.keyboard.press("Control+U");
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "an inline image a program prints is drawn",
  async () => {
    const { page } = await openTerminal(MAIN);
    // A 4x4 red PNG in iTerm2's inline image protocol, stretched over 4x2 cells.
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGP4z8DwHxkzkC4AADxAH+HggXe0AAAAAElFTkSuQmCC";
    await typeUntilText(
      page,
      `printf '\\033]1337;File=inline=1;size=75;width=4;height=2;preserveAspectRatio=0:${png}\\a'; echo IMAGE-DRAWN`,
      "IMAGE-DRAWN",
    );
    await until(() => redPainted(page), true, budget(15_000));
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "kitty graphics: an image is uploaded once, re-placed by id after its placements are deleted, and deleted",
  async () => {
    const { page } = await openTerminal(MAIN);
    // The sequences pi's fullscreen mode sends: transmit-and-display under an id without moving the
    // cursor, delete every placement while keeping the data (`d=a`), place again by id (`a=p`), and
    // finally delete the image with its data (`d=I`).
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGP4z8DwHxkzkC4AADxAH+HggXe0AAAAAElFTkSuQmCC";
    const kitty = (controls: string, payload = ""): string =>
      // C=1 leaves the cursor at the image's corner: the newlines step past the image without
      // writing over its cells, which would erase them.
      `printf '\\033_G${controls}${payload === "" ? "" : `;${payload}`}\\033\\\\\\n\\n\\n'`;
    await typeUntilText(
      page,
      `clear; ${kitty("a=T,f=100,q=2,C=1,c=4,r=2,i=7", png)}; echo KITTY-SENT`,
      "KITTY-SENT",
    );
    await until(() => redPainted(page), true, budget(15_000));

    await typeUntilText(page, `${kitty("a=d,d=a,q=2")}; echo KITTY-CLEARED`, "KITTY-CLEARED");
    await until(() => redPainted(page), false, budget(15_000));

    await typeUntilText(page, `${kitty("a=p,q=2,i=7,c=4,r=2,C=1")}; echo KITTY-PLACED`, "KITTY-PLACED");
    await until(() => redPainted(page), true, budget(15_000));

    await typeUntilText(page, `${kitty("a=d,d=I,i=7,q=2")}; echo KITTY-DELETED`, "KITTY-DELETED");
    await until(() => redPainted(page), false, budget(15_000));
    await typeUntilText(page, `${kitty("a=p,q=2,i=7,c=4,r=2,C=1")}; echo KITTY-GONE`, "KITTY-GONE");
    await Bun.sleep(500); // room for the deleted image to be painted, which must not be
    expect(await redPainted(page)).toBe(false);
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a multi-line paste is inserted, not executed",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    await typeUntilText(page, "echo PASTE-INSERT-READY", "PASTE-INSERT-READY");
    await awaitBracketedPaste(page);
    const one = join(dir, "paste-one.txt");
    const two = join(dir, "paste-two.txt");
    await pasteText(page, "touch paste-one.txt\ntouch paste-two.txt\n");
    // Both lines sit in the shell's edit buffer — a bracketed paste — so nothing has run yet.
    await until(async () => (await terminalText(page)).includes("paste-two.txt"), true, budget(10_000));
    await Bun.sleep(500); // room for the shell to run a line, which it must not
    expect(await Bun.file(one).exists()).toBe(false);
    expect(await Bun.file(two).exists()).toBe(false);
    // Submitting runs both.
    await page.keyboard.press("Enter");
    await until(
      async () => (await Bun.file(one).exists()) && (await Bun.file(two).exists()),
      true,
      budget(10_000),
    );
    expect(await Bun.file(one).exists()).toBe(true);
    expect(await Bun.file(two).exists()).toBe(true);
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a multi-line paste is still inserted after a reload",
  async () => {
    const { page, dir } = await openTerminal(MAIN);
    await typeUntilText(page, "echo PASTE-RELOAD-READY", "PASTE-RELOAD-READY");
    // The screen the server restores must still carry bracketed paste, or the paste that follows
    // would submit every line.
    await page.reload();
    await page.waitForSelector(".terminal-screen .xterm-screen", { timeout: 15_000 });
    await page.locator(".terminal-screen").click();
    await typeUntilText(page, "echo PASTE-AFTER-RELOAD", "PASTE-AFTER-RELOAD");
    await awaitBracketedPaste(page);
    const one = join(dir, "paste-reload-one.txt");
    const two = join(dir, "paste-reload-two.txt");
    await pasteText(page, "touch paste-reload-one.txt\ntouch paste-reload-two.txt\n");
    await until(
      async () => (await terminalText(page)).includes("paste-reload-two.txt"),
      true,
      budget(10_000),
    );
    await Bun.sleep(500); // room for the shell to run a line, which it must not
    expect(await Bun.file(one).exists()).toBe(false);
    expect(await Bun.file(two).exists()).toBe(false);
    await page.keyboard.press("Enter");
    await until(
      async () => (await Bun.file(one).exists()) && (await Bun.file(two).exists()),
      true,
      budget(10_000),
    );
    await page.close();
  },
  90_000,
);

test.skipIf(!usable)(
  "a text size changed elsewhere on the page reaches the terminal, and its pty once it is shown",
  async () => {
    const { page, dir } = await openTerminal(MAIN, { controls: "1" });
    await page.keyboard.press("Control+Digit0");
    const before = await terminalSize(page);
    await pressControl(page, "Larger elsewhere");
    await until(() => terminalFontSize(page), 14, budget(5_000));
    await until(async () => (await terminalSize(page)).cols < before.cols, true, budget(5_000));
    const visible = await terminalSize(page);

    await pressControl(page, "Hide pane");
    for (let step = 0; step < 4; step++) await pressControl(page, "Larger elsewhere");
    await until(() => terminalFontSize(page), 18, budget(5_000));
    // Hidden, there is no room to measure: the shell is not resized to a grid nobody sees.
    expect(await terminalSize(page)).toEqual(visible);
    await pressControl(page, "Show pane");
    await until(async () => (await terminalSize(page)).cols < visible.cols, true, budget(5_000));

    const { cols, rows } = await terminalSize(page);
    const out = join(dir, "size-elsewhere.txt");
    await page.locator(".terminal-screen").click();
    await page.keyboard.type(`stty size > ${out}\n`);
    await until(
      async () => ((await Bun.file(out).exists()) ? (await Bun.file(out).text()).trim() : ""),
      `${rows} ${cols}`,
      budget(10_000),
    );
    await page.keyboard.press("Control+Digit0");
    await until(() => terminalFontSize(page), 13, budget(5_000));
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "the find field's text-size chords are the pane's",
  async () => {
    const { page } = await openTerminal(MAIN);
    await page.locator(".terminal-screen").click();
    await page.keyboard.press("Control+Digit0");
    await until(() => terminalFontSize(page), 13, budget(5_000));
    // The app around the pane resizes its window on a chord that gets this far.
    await page.evaluate(() => {
      window.addEventListener("keydown", (e) => {
        if (e.key === "-") document.body.dataset.leaked = "1";
      });
    });
    await page.keyboard.press("Control+f");
    const find = page.getByLabel("Find in terminal");
    await find.focus();
    await page.keyboard.press("Control+Minus");
    await until(() => terminalFontSize(page), 12, budget(5_000));
    expect(await page.evaluate(() => document.body.dataset.leaked)).toBeUndefined();
    // Typing a - is still typing.
    await page.keyboard.press("Minus");
    expect(await find.inputValue()).toBe("-");
    await page.keyboard.press("Control+Digit0");
    await until(() => terminalFontSize(page), 13, budget(5_000));
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "the font-size chords change and reset the terminal",
  async () => {
    const { page } = await openTerminal(MAIN);
    expect(await terminalFontSize(page)).toBe(13);
    await page.locator(".terminal-screen").click();
    await page.keyboard.press("Control+Minus");
    await until(() => terminalFontSize(page), 12, budget(5_000));
    await page.keyboard.press("Control+Equal");
    await until(() => terminalFontSize(page), 13, budget(5_000));
    await page.keyboard.press("Control+Minus");
    await page.keyboard.press("Control+Minus");
    await page.keyboard.press("Control+Digit0");
    await until(() => terminalFontSize(page), 13, budget(5_000));
    // A typed +, which needs Shift on a US keyboard.
    await page.keyboard.press("Control+Shift+Equal");
    await until(() => terminalFontSize(page), 14, budget(5_000));

    // The menu changes it too, and stays open for the next step.
    await page.locator(".terminal-screen").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Larger text" }).click();
    await page.getByRole("menuitem", { name: "Larger text" }).click();
    await until(() => terminalFontSize(page), 16, budget(5_000));
    await page.getByRole("menuitem", { name: "Reset text size" }).click();
    await until(() => terminalFontSize(page), 13, budget(5_000));
    expect(await page.getByRole("menuitem", { name: "Reset text size" }).isDisabled()).toBe(true);
    // The item it was clicked on is disabled now, and the keys still go to the terminal.
    await page.keyboard.press("Control+Equal");
    await until(() => terminalFontSize(page), 14, budget(5_000));
    await page.keyboard.press("Control+Digit0");
    await until(() => terminalFontSize(page), 13, budget(5_000));
    await page.locator(".terminal-screen").click({ position: { x: 5, y: 5 } });
    await page.locator(".terminal-menu").waitFor({ state: "detached" });

    // The size is this device's, kept through the page's preferences: a reload keeps it.
    await page.keyboard.press("Control+Minus");
    await until(() => terminalFontSize(page), 12, budget(5_000));
    await page.reload({ waitUntil: "domcontentloaded" });
    await until(() => terminalFontSize(page), 12, budget(20_000));
    expect(await page.evaluate(() => localStorage.getItem("corvi:terminal-font-size"))).toBe("12");
    await page.locator(".terminal-screen").click();
    await page.keyboard.press("Control+Digit0");
    await until(() => terminalFontSize(page), 13, budget(5_000));
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a page that goes away while its socket is being opened does not take the server down",
  async () => {
    await (await openTerminal(MAIN)).page.close();
    const { port } = new URL(url);
    // The upgrade waits for the session before the handshake; a client that resets meanwhile is
    // what a reload or a closed page does.
    for (let attempt = 0; attempt < 5; attempt++) {
      const raw = connect(Number(port), "127.0.0.1");
      raw.on("error", () => undefined);
      await new Promise<void>((resolve) => raw.once("connect", () => resolve()));
      raw.write(
        `GET /terminal/socket?session=${MAIN}&cols=80&rows=24 HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
          "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
      );
      // Most resets land at once; some after a moment, so the request has surely arrived and the
      // server is waiting on the session when the page goes.
      if (attempt % 2 === 1) await Bun.sleep(20);
      raw.resetAndDestroy();
    }
    await Bun.sleep(500); // room for the last reset to reach the server, and to end it if it can
    expect(server.exitCode).toBeNull();
    expect((await fetch(`${url}/`)).ok).toBe(true);
    const { page } = await openTerminal(MAIN);
    await typeUntilText(page, "echo STILL-SERVING", "STILL-SERVING");
    await page.close();
  },
  60_000,
);

test.skipIf(!usable)(
  "a test that leaves the shared shell at an open quote is the one that fails, and the shell comes back",
  async () => {
    const { page } = await openTerminal(MAIN);
    // What a stray paste once did: a quote that is never closed, so the shell waits at its
    // continuation prompt and everything typed after it, a later test's commands included, goes
    // into the string. That prompt is the shell's and the user's to word (zsh's `quote>`, bash's
    // `>`, a prompt theme's own), so the wait is for the line to have reached the shell: its echo.
    // The check's own input arrives after it, in order.
    await page.keyboard.type("echo 'left open\n");
    await until(
      async () => (await terminalLines(page)).some((line) => line.includes("echo 'left open")),
      true,
    );
    expect(
      await requireCleanPrompt().then(
        () => "clean",
        (error: unknown) => String(error),
      ),
    ).toContain("left the shared shell unable to run a command");
    // Put back: the check after this test finds a prompt that runs a command.
    expect(await promptRuns()).toBe(true);
  },
  45_000,
);

test.skipIf(!usable)(
  "the grid stays inside a host with a border, at every height",
  async () => {
    const { page } = await openTerminal(MAIN);
    await awaitAttached(page);
    await page.addStyleTag({
      content: ".terminal-screen { box-sizing: border-box; border: 1px solid; }",
    });
    const viewport = page.viewportSize();
    if (viewport === null) throw new Error("the page has no viewport");
    const first = await poll(
      () => verticalFit(page),
      (fit) => fit !== null,
      budget(10_000),
    );
    if (first === null) throw new Error("the grid never settled");
    // Through a whole row, so that one of the heights leaves less room than the border takes.
    for (let step = 0; step <= Math.ceil(first.cellHeight); step += 1) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height - step });
      // The pane fits in its ResizeObserver, which runs within the frame: two frames on, it has.
      await page.evaluate(
        () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      );
      const fit = await poll(
        () => verticalFit(page),
        (now) => now !== null,
        budget(10_000),
      );
      expect(fit).not.toBeNull();
      expect(fit!.gridHeight).toBeLessThanOrEqual(fit!.room);
      expect(fit!.room - fit!.gridHeight).toBeLessThan(fit!.cellHeight);
    }
    await page.close();
  },
  60_000,
);
