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
 * The rules are webview-guard.ts's, tested without Electron; `installWebviewGuard` wires them to
 * the window, and tests/integration/e2e/desktopBrowserTabs.page.test.ts drives a guest in the
 * app's window (popups, the menu, a page kept across a switch).
 */
import {
  Menu,
  session,
  shell,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";
import type { TextSizeChange } from "@corvi/web/text-size";

import {
  BROWSER_PARTITION,
  chromeUserAgent,
  guardGuest,
  guestTextSize,
  isBrowserTabUrl,
  type GuestParams,
  type GuestPreferences,
} from "./webview-guard.ts";

export { BROWSER_PARTITION, isBrowserTabUrl } from "./webview-guard.ts";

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
 * right-click menus now; `inspect` whether the menus may offer the developer tools; `textSize` is told
 * of a text-size chord pressed in a tab, which the tab's page then does not see. */
export const installWebviewGuard = (
  win: BrowserWindow,
  options: {
    readonly contextMenu: () => boolean;
    readonly inspect: boolean;
    readonly textSize: (change: TextSizeChange) => void;
  },
): void => {
  const profile = session.fromPartition(BROWSER_PARTITION);
  // Nothing in a browser tab is granted a permission: no camera, no location, no notifications.
  profile.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  // A tab says it is Chrome, as a browser would, not an embedded Electron app.
  profile.setUserAgent(chromeUserAgent(process.platform, process.versions.chrome ?? ""));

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
    // Chromium remembers a zoom per site, in the tabs' own profile: a site last shown at another
    // interface size would come back at that one.
    guest.on("did-navigate", () => guest.setZoomFactor(win.webContents.getZoomFactor()));
    guest.on("before-input-event", (event, input) => {
      const change = guestTextSize(input);
      if (change === undefined) return;
      event.preventDefault();
      options.textSize(change);
    });
    guest.on("context-menu", (_menuEvent, params) => {
      if (!options.contextMenu()) return;
      Menu.buildFromTemplate(guestMenu(guest, params, options.inspect)).popup({ window: win });
    });
  });
};
