/**
 * A change's browser tabs, in the app: the `<webview>` guests the page attaches, and what keeps them
 * from being anything more than a web page.
 *
 * The app window turns on `webviewTag` so the page can show any site (an iframe is refused by many),
 * and every guest is checked as it attaches: it runs sandboxed, isolated, without Node or a preload,
 * in one persistent profile of its own (`BROWSER_PARTITION`) that shares no cookies or permissions
 * with Corvi's own page, and only on `http:` and `https:`. A guest never opens a window of its own:
 * a link that asks for one goes to the system's browser. An agent can read a guest back (a
 * screenshot, its text) through the page that holds it, only while it shows a page on this
 * machine's loopback (`readGuest`).
 *
 * The rules are webview-guard.ts's, tested without Electron; `installWebviewGuard` wires them to
 * the window, and tests/integration/e2e/desktopBrowserTabs.page.test.ts drives a guest in the
 * app's window (popups, the menu, a page kept across a switch).
 */
import {
  Menu,
  session,
  shell,
  webContents,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";
import type { CorviHost } from "@corvi/web/host";
import type { TextSizeChange } from "@corvi/web/text-size";

import {
  agentMayRead,
  BROWSER_PARTITION,
  chromeUserAgent,
  READ_TEXT_MAX,
  unreadableFrame,
  guardGuest,
  guestLeader,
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
 * of a text-size chord pressed in a tab, and `leader` of the leader chord, which the tab's page then
 * does not see. */
export const installWebviewGuard = (
  win: BrowserWindow,
  options: {
    readonly contextMenu: () => boolean;
    readonly inspect: boolean;
    readonly textSize: (change: TextSizeChange) => void;
    readonly leader: () => void;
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
      if (guestLeader(input)) {
        event.preventDefault();
        // Holding the chord must not open and close the mode at the key's repeat rate.
        if (!input.isAutoRepeat) options.leader();
        return;
      }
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

/** What a read of a guest gives the page to pass on: the page as it is, or why it was not read. The
 * page's own type for it, which the server takes as it is. */
export type GuestRead = Awaited<ReturnType<NonNullable<CorviHost["readBrowserTab"]>>>;

/** How long a capture or a text read may take before it is given up on: well inside the server's
 * wait. */
const CAPTURE_TIMEOUT_MS = 5_000;

const within = <A>(ms: number, promise: Promise<A>): Promise<A | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolveLate) => {
    timer = setTimeout(() => resolveLate(undefined), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

/** The isolated world a page's text is read in: the page's own scripts cannot see or change it. */
const READ_WORLD = 1_000;

/** Read one guest for an agent, asked by the page `host` that holds it: only a `<webview>` of that
 * page, in the tabs' profile, while it shows a page on this machine's loopback or its private network (`agentMayRead`).
 * Every refusal is an answer, not a throw: the agent is told why. */
export const readGuest = async (host: WebContents, guestId: unknown, kind: unknown): Promise<GuestRead> => {
  const refused = (reason: string): GuestRead => ({ kind: "refused", reason });
  if (typeof guestId !== "number" || (kind !== "screenshot" && kind !== "text")) return refused("not a read");
  const guest = webContents.fromId(guestId);
  if (
    guest === undefined ||
    guest.isDestroyed() ||
    guest.getType() !== "webview" ||
    guest.hostWebContents !== host ||
    guest.session !== session.fromPartition(BROWSER_PARTITION)
  ) {
    return refused("that is not a browser tab of this window");
  }
  const url = guest.getURL();
  const notLocal = (address: string): GuestRead =>
    refused(
      `${address} is not a page on this machine or its private network ` +
        "(localhost, 127.0.0.1, [::1], 10.x, 172.16–31.x, 192.168.x, fc00::/7): " +
        "an agent reads only those, never a site signed in to in the tabs' profile",
    );
  if (!agentMayRead(url)) return notLocal(url);
  // Where the page and every frame in it are: a screenshot shows them all.
  const where = (): string =>
    [guest.getURL(), ...guest.mainFrame.framesInSubtree.map((frame) => frame.url)].join("\n");
  const framed = unreadableFrame(guest.mainFrame.framesInSubtree.map((frame) => frame.url));
  if (framed !== undefined) return notLocal(`${url} frames ${framed}, which`);
  const before = where();
  const read = await readNow(guest, kind, url);
  // A page that went elsewhere while it was read, and stayed there, may have shown something else:
  // not handed over.
  if (guest.isDestroyed() || where() !== before)
    return refused(`${url} navigated while it was read: try again`);
  return read;
};

/** Read a guest already found readable. */
const readNow = async (guest: WebContents, kind: "screenshot" | "text", url: string): Promise<GuestRead> => {
  const refused = (reason: string): GuestRead => ({ kind: "refused", reason });
  try {
    if (kind === "screenshot") {
      // A tab kept out of sight paints no frames: the capture counts as a viewer while it runs, so
      // Chromium paints one (`stayHidden` would keep it from painting, and the capture would wait
      // for ever). The page stays out of sight: the window's page hides it, not Chromium.
      const image = await within(CAPTURE_TIMEOUT_MS, guest.capturePage());
      if (image === undefined) return refused(`${url} did not paint within ${CAPTURE_TIMEOUT_MS / 1000} s`);
      if (image.isEmpty()) return refused(`${url} showed nothing to capture`);
      return { kind, url, png: image.toPNG().toString("base64") };
    }
    const read: unknown = await within(
      CAPTURE_TIMEOUT_MS,
      guest.executeJavaScriptInIsolatedWorld(READ_WORLD, [
        { code: "document.body ? document.body.innerText : document.documentElement.textContent ?? ''" },
      ]),
    );
    if (read === undefined) return refused(`${url} did not answer within ${CAPTURE_TIMEOUT_MS / 1000} s`);
    const text = typeof read === "string" ? read : "";
    return {
      kind,
      url,
      title: guest.getTitle(),
      text: text.slice(0, READ_TEXT_MAX),
      truncated: text.length > READ_TEXT_MAX,
    };
  } catch (cause) {
    return refused(`${url} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
};
