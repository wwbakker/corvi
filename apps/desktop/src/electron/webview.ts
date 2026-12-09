/**
 * A change's browser tabs, in the app: the `<webview>` guests the page attaches, and what keeps them
 * from being anything more than a web page.
 *
 * The app window turns on `webviewTag` so the page can show any site (an iframe is refused by many),
 * and every guest is checked as it attaches: it runs sandboxed, isolated, without Node or a preload,
 * in one persistent profile of its own (`BROWSER_PARTITION`) that shares no cookies or permissions
 * with Corvi's own page, and only on `http:` and `https:`. A guest never opens a window of its own:
 * a link that asks for one goes to the system's browser.
 *
 * The rules are plain functions over the values Electron hands the `will-attach-webview` handler,
 * so they are tested without Electron (test/desktopWebview.test.ts); `installWebviewGuard` wires
 * them to the window.
 */
import {
  Menu,
  session,
  shell,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";

/** The one profile every browser tab uses: sign-ins survive a restart, and none of it is Corvi's. */
export const BROWSER_PARTITION = "persist:corvi-browser";

/** Whether a guest may show this address: a web page, nothing else. */
export const isBrowserTabUrl = (url: string): boolean => {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

/** The parts of `will-attach-webview`'s values the guard reads and writes. */
export type GuestPreferences = {
  preload?: string;
  nodeIntegration?: boolean;
  nodeIntegrationInSubFrames?: boolean;
  nodeIntegrationInWorker?: boolean;
  contextIsolation?: boolean;
  sandbox?: boolean;
  webviewTag?: boolean;
  webSecurity?: boolean;
  allowRunningInsecureContent?: boolean;
};

export type GuestParams = Record<string, string>;

/** Make a guest's preferences safe in place, and say whether it may attach at all: only in the
 * browser tabs' profile, and only at a web page's address. The page asks for nothing beyond that,
 * so anything else is refused rather than corrected. */
export const guardGuest = (preferences: GuestPreferences, params: GuestParams): boolean => {
  delete preferences.preload;
  preferences.nodeIntegration = false;
  preferences.nodeIntegrationInSubFrames = false;
  preferences.nodeIntegrationInWorker = false;
  preferences.contextIsolation = true;
  preferences.sandbox = true;
  preferences.webviewTag = false;
  preferences.webSecurity = true;
  preferences.allowRunningInsecureContent = false;
  return params.partition === BROWSER_PARTITION && isBrowserTabUrl(params.src ?? "");
};

/** The right-click menu inside a browser tab: what a browser's own offers for text and links. */
const guestMenu = (
  guest: WebContents,
  params: Electron.ContextMenuParams,
  inspect: boolean,
): MenuItemConstructorOptions[] => {
  const template: MenuItemConstructorOptions[] = [];
  if (params.isEditable) {
    template.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" });
  } else if (params.selectionText.trim()) {
    template.push({ role: "copy" });
  }
  if (params.linkURL && isBrowserTabUrl(params.linkURL)) {
    template.push({ label: "Open link in browser", click: () => void shell.openExternal(params.linkURL) });
  }
  if (template.length) template.push({ type: "separator" });
  template.push({
    label: "Back",
    enabled: guest.navigationHistory.canGoBack(),
    click: () => guest.navigationHistory.goBack(),
  });
  template.push({ label: "Reload", click: () => guest.reload() });
  if (inspect)
    template.push({ label: "Inspect element", click: () => guest.inspectElement(params.x, params.y) });
  return template;
};

/** Let the window show browser tabs, guarded. `contextMenu` says whether the page's setting allows
 * right-click menus now; `inspect` whether the menus may offer the developer tools. */
export const installWebviewGuard = (
  win: BrowserWindow,
  options: { readonly contextMenu: () => boolean; readonly inspect: boolean },
): void => {
  // Nothing in a browser tab is granted a permission: no camera, no location, no notifications.
  session
    .fromPartition(BROWSER_PARTITION)
    .setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  win.webContents.on("will-attach-webview", (event, preferences, params) => {
    if (!guardGuest(preferences as GuestPreferences, params as GuestParams)) event.preventDefault();
  });

  win.webContents.on("did-attach-webview", (_event, guest) => {
    guest.setWindowOpenHandler(({ url }) => {
      if (isBrowserTabUrl(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    guest.on("will-navigate", (event, url) => {
      if (!isBrowserTabUrl(url)) event.preventDefault();
    });
    guest.on("will-redirect", (event, url) => {
      if (!isBrowserTabUrl(url)) event.preventDefault();
    });
    guest.on("context-menu", (_menuEvent, params) => {
      if (!options.contextMenu()) return;
      Menu.buildFromTemplate(guestMenu(guest, params, options.inspect)).popup({ window: win });
    });
  });
};
