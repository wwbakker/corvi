/**
 * The Corvi window, in Electron.
 *
 * The page's first row supplies the title bar (docs/manual/interface.md). Electron provides
 * native window controls, notifications, IPC, and owns the lifecycle of the server process
 * (`./server-launch.ts`), native menus (`./menu.ts`), and cold-launch theme color (`./theme-bg.ts`).
 */
import { BrowserWindow, Menu, Notification, app, ipcMain, nativeTheme, session, shell } from "electron";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { TRAFFIC_LIGHTS, trafficLightPosition } from "@corvi/web/chrome";
import type { HostNotice } from "@corvi/web/host";
import { ID, PRODUCT, dataDir, env } from "@corvi/configuration/node";
import { isOursUrl, opensExternally } from "./links.ts";
import { buildMenu, menuFor } from "./menu.ts";
import { answers, createOwnedServer, logPath, pickFreePort } from "./server-launch.ts";
import { readThemeBackground, writeThemeBackground } from "./theme-bg.ts";
import { installWebviewGuard, isBrowserTabUrl, readGuest } from "./webview.ts";
import { validZoom } from "./zoom.ts";

const DEFAULT_TITLE = PRODUCT;
/** The sound theme events a notice plays: an agent that needs your input asks for you; one whose
 * turn is done only says so, more quietly. */
const SOUND_EVENTS = { input: "message-new-instant", done: "complete" } as const;
/** The macOS system sounds for the same two (`/System/Library/Sounds`). */
const MAC_SOUNDS = { input: "default", done: "Glass" } as const;

type SoundKind = keyof typeof SOUND_EVENTS;

const isMac = process.platform === "darwin";
const isLinux = process.platform === "linux";

const copyName = app.getName();
app.setName(ID);
if (isLinux) app.setDesktopName(`${ID}.desktop`);
{
  const profile = copyName && copyName !== ID ? `${PRODUCT} Electron (${copyName})` : `${PRODUCT} Electron`;
  const userData = join(app.getPath("appData"), profile);
  mkdirSync(userData, { recursive: true });
  app.setPath("userData", userData);
}

const root = (): string => {
  const fromEnv = process.env[env("APP_ROOT")]?.trim();
  if (fromEnv) return fromEnv;
  try {
    const pkg = JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")) as {
      corviRoot?: string;
    };
    return pkg.corviRoot ?? "";
  } catch {
    return "";
  }
};

const which = (command: string): string | null => {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    const candidate = join(dir, command);
    if (dir && existsSync(candidate)) return candidate;
  }
  return null;
};

const soundCommand = (kind: SoundKind): string[] | null => {
  const event = SOUND_EVENTS[kind];
  const canberra = which("canberra-gtk-play");
  if (canberra) return [canberra, "-i", event];
  const themeFile = `/usr/share/sounds/freedesktop/stereo/${event}.oga`;
  const paplay = which("paplay");
  return paplay && existsSync(themeFile) ? [paplay, themeFile] : null;
};

const playSound = (kind: SoundKind): void => {
  const command = soundCommand(kind);
  const [exe, ...args] = command ?? [];
  if (!exe) return;
  try {
    spawn(exe, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // no sound is not a failure
  }
};

const show = (win: BrowserWindow, background: string, message: string): void => {
  const html = `<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:${background};color:#b7b4e4;font:14px ui-sans-serif,system-ui,sans-serif">${message}</body>`;
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
};

// --- Notifications ------------------------------------------------------------

const notices = new Map<string, Notification>();

const present = (win: BrowserWindow): void => {
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
};

const openFromNotice = (win: BrowserWindow, change: string, window: string, source: string): void => {
  const send = (): void => win.webContents.send(`${ID}:open-window`, change, window, source);
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
  else send();
};

const notify = (win: BrowserWindow, body: HostNotice): void => {
  if (!Notification.isSupported()) return;
  const change = body.change ?? "";
  const window = body.window ?? "";
  const source = body.source ?? "";
  const key = body.id || `${source}\n${change}\n${window}`;
  // A notice that does not say why sounds like one that needs you, as every notice did before.
  const kind: SoundKind = body.reason === "done" ? "done" : "input";
  const options: Electron.NotificationConstructorOptions = {
    title: body.title || DEFAULT_TITLE,
    id: key,
    body: body.body ?? "",
    silent: !body.sound,
  };
  if (isMac) {
    options.subtitle = body.subtitle ?? "";
    options.sound = body.sound ? MAC_SOUNDS[kind] : undefined;
    options.silent = false;
  } else {
    options.body = [body.subtitle, body.body].filter(Boolean).join("\n");
    options.silent = true;
    if (body.sound) playSound(kind);
  }

  const notice = new Notification(options);
  notices.get(key)?.close();
  notices.set(key, notice);
  notice.on("close", () => {
    if (notices.get(key) === notice) notices.delete(key);
  });
  notice.on("click", () => {
    present(win);
    // Without a window (it closed with its run) the click opens the change.
    if (change) openFromNotice(win, change, window, source);
  });
  notice.show();
};

// --- Window -------------------------------------------------------------------

let contextMenu = true;

const createWindow = (background: string): BrowserWindow => {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    show: false,
    backgroundColor: background,
    title: DEFAULT_TITLE,
    ...(isMac ? { titleBarStyle: "hidden" as const, trafficLightPosition: TRAFFIC_LIGHTS.position } : {}),
    webPreferences: {
      preload: join(app.getAppPath(), "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // A change's browser tabs are `<webview>` guests; every one is checked as it attaches.
      webviewTag: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  installWebviewGuard(win, {
    contextMenu: () => contextMenu,
    inspect: !app.isPackaged,
    textSize: (change) => win.webContents.send(`${ID}:text-size`, change),
    leader: () => win.webContents.send(`${ID}:leader`),
  });

  win.webContents.on("will-prevent-unload", (event) => {
    if (process.env[env("WINDOW_DEBUG")]) console.log(`${ID}: the page tried to prevent unload; allowing it`);
    event.preventDefault();
  });

  win.webContents.on("context-menu", (_event, params) => {
    if (!contextMenu) return;
    const template = menuFor(win, params);
    if (template.length) Menu.buildFromTemplate(template).popup({ window: win });
  });

  if (process.env[env("WINDOW_DEBUG")]) {
    win.on("close", () => console.log(`${ID}: window close`));
    win.on("closed", () => console.log(`${ID}: window closed`));
    win.webContents.on("unresponsive", () => console.log(`${ID}: window unresponsive`));
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isOursUrl(url) && opensExternally(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (isOursUrl(url)) return;
    event.preventDefault();
    if (opensExternally(url)) void shell.openExternal(url);
  });

  if (process.env[env("WINDOW_DEBUG")]) {
    win.webContents.on("console-message", (...args: unknown[]) => {
      const first = args[0];
      const message =
        first && typeof first === "object" && "message" in first
          ? String((first as { message: unknown }).message)
          : String(args[2] ?? "");
      console.log(`${ID}: ${message}`);
    });
  }
  return win;
};

// --- Lifecycle ----------------------------------------------------------------

const ownedServer = createOwnedServer();
let port = 43117;
let stopping = false;

const run = async (): Promise<void> => {
  nativeTheme.themeSource = "dark";
  buildMenu();

  const background = readThemeBackground();
  const checkout = root();
  const pinned = process.env[env("PORT")] ? Number(process.env[env("PORT")]) : 0;
  port = pinned > 0 ? pinned : await pickFreePort();
  const url = `http://127.0.0.1:${port}/`;

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = details.requestingUrl || webContents.getURL();
    const allowed =
      permission === "media" || permission === "clipboard-read" || permission === "clipboard-sanitized-write";
    callback(allowed && isOursUrl(origin));
  });

  ipcMain.on(`${ID}:context-menu`, (_event, enabled) => {
    contextMenu = enabled === true;
  });

  // A browser tab's "open in browser": the window's own link rule keeps localhost pages, which is
  // exactly what a dev server is, so the page names the address it wants the system to open.
  ipcMain.on(`${ID}:open-external`, (_event, url) => {
    if (typeof url === "string" && isBrowserTabUrl(url)) void shell.openExternal(url);
  });

  ipcMain.on(`${ID}:theme-color`, (_event, hex) => {
    writeThemeBackground(hex);
  });

  ipcMain.on(`${ID}:zoom`, (event, value) => {
    const factor = validZoom(value);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (factor === undefined || !win) return;
    win.webContents.setZoomFactor(factor);
    if (isMac) win.setWindowButtonPosition(trafficLightPosition(factor));
  });

  ipcMain.on(`${ID}:restart`, () => {
    if (isLinux && resolve(app.getAppPath()) === resolve(join(dataDir(), "app"))) {
      // Clear any CORVI_APP_ROOT exported by an older launcher so the restarted app picks up
      // the newly installed checkout (and its Electron binary via the reinstalled launcher).
      delete process.env[env("APP_ROOT")];
      const launcher = join(homedir(), ".local", "bin", ID);
      if (existsSync(launcher)) {
        app.relaunch({ execPath: launcher, args: ["start"] });
        app.quit();
        return;
      }
    }
    app.relaunch();
    app.quit();
  });

  // An agent reads a browser tab: the page names the guest it holds, and the guard decides.
  ipcMain.handle(`${ID}:read-tab`, (event, guestId, kind) => readGuest(event.sender, guestId, kind));

  ipcMain.handle(`${ID}:notify`, (event, body) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !body || (body as HostNotice).kind !== "notify") return;
    notify(win, body as HostNotice);
  });

  const win = createWindow(background);
  show(win, background, `Starting ${PRODUCT}…`);

  if (pinned > 0 && (await answers(url))) {
    void win.loadURL(url);
    return;
  }
  if (!checkout || !existsSync(join(checkout, "apps", "server", "src", "server.ts"))) {
    show(win, background, `No ${PRODUCT} checkout to serve — reinstall the app from the repository.`);
    return;
  }
  ownedServer.start(port, checkout, app.isPackaged);
  if (await ownedServer.waitUntilReady(url)) {
    void win.loadURL(url);
  } else {
    show(win, background, `The server did not start — see ${logPath()}`);
  }
};

app.on("window-all-closed", () => app.quit());
app.on("before-quit", (event) => {
  if (!ownedServer.isRunning() || stopping) return;
  event.preventDefault();
  stopping = true;
  void ownedServer.stop(port).finally(() => app.quit());
});

void app
  .whenReady()
  .then(run)
  .catch((error: unknown) => {
    console.error(error);
    app.exit(1);
  });
