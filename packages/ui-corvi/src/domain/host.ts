/**
 * The host capability: what the page asks the window for, and what the window calls back.
 *
 * The page runs in two kinds of place — the app's own window (Electron, docs/manual/install.md)
 * and a real browser. Only the app has a host: it shows the notification the page asks for, and
 * answers a click by asking the page to open the change and the window the notice was about. A
 * browser has no bridge, so the page falls back to the browser's own `Notification`
 * (packages/ui-corvi/src/app-root/notify.tsx), which is the same entry point a click uses.
 *
 * This file is the vocabulary both sides speak; the transport is the preload's
 * `contextBridge` (`window.corviHost`, apps/desktop/src/electron/preload.ts), and nothing here runs.
 */
import type { BrowserReadKind, BrowserReadReplyDto } from "@corvi/contracts/browser";
import type { TextSizeChange } from "@corvi/terminals/model";
import type { AttentionReason } from "./terminal.ts";

/** One window that has started wanting the user, in the shape the host shows it. */
export type HostNotice = {
  /** The page only ever asks for notifications; the host ignores anything else. */
  kind: "notify";
  /** Stable per change and window: a repeat replaces its banner instead of stacking a second. */
  id: string;
  /** What the window is called: the session's name when it has one. */
  title: string;
  /** The change's name — the subtitle on macOS, the body's first line where there is no subtitle. */
  subtitle: string;
  /** The presenter's own words, e.g. the first sentence of the agent's last answer. */
  body: string;
  /** Whether the host should play the notification sound; the settings file decides. */
  sound: boolean;
  /** Why the window wants you, when its agent said: the host plays a quieter sound for a turn
   * that is `done` than for one blocked on your `input`. Absent is treated as `input`. */
  reason?: AttentionReason;
  /** The change the window belongs to. */
  change: string;
  /** The window's backing session id — stable across reordering, unlike the index. Empty when the
   * window closed and a click has only the change to open. */
  window: string;
  /** Which source the change belongs to: the local workspace id for a remote one, absent (or
   * empty) for the local server. The click-back hands it to the page so a remote notice opens
   * the remote change, not a local one that happens to share its id. */
  source?: string;
};

/** The platforms the page's chrome has to tell apart: macOS keeps its traffic lights in the
 * page's own top row, the others draw nothing there (packages/ui-corvi/src/domain/chrome.ts). */
export type HostPlatform = "darwin" | "linux" | "win32";

/** The app window's side of the contract, exposed to the page as `window.corviHost`. */
export type CorviHost = {
  /** The window's platform, read synchronously: the page lays its chrome out before the first
   * paint, and the server's own answer (the terminal's key hints) is a fetch later. */
  platform: HostPlatform;
  /** Show a notification. The host decides how; today that is Electron's `Notification`. */
  notify: (payload: HostNotice) => void;
  /** Register the click-back, called after a notification click raises the window. The page
   * registers once, on mount, so its handler exists before any notice can arrive. `source` is
   * the `HostNotice.source` the notification carried: absent for the local server. */
  onOpenWindow: (callback: (change: string, window: string, source?: string) => void) => void;
  /** Whether right-clicking should show the browser's own menu. The setting lives in the server's
   * config, which the host does not read, so the page it is showing says so — on mount and whenever
   * it changes. */
  setContextMenu: (enabled: boolean) => void;
  /** Restart the app: the answer to "Restart now" after an update, where the new code is waiting.
   * The window's own process relaunches it (apps/desktop/src/electron/main.ts); a real browser has
   * no host and the page says to quit and reopen instead. */
  restart: () => void;
  /** Report the active theme's base background colour (`#rrggbb`) so the native window's next
   * cold launch starts in the user's chosen theme without flashing Dusk. */
  setThemeColor?: (hex: string) => void;
  /** Scale the whole window, as a browser's zoom does: 1 is 100%. Absent in a real browser, which
   * has a zoom of its own. */
  setZoom?: (factor: number) => void;
  /** Register what a text-size chord does when a browser tab's page has the keyboard: its keys never
   * reach this page, so the window reads the chord there and passes it on. One
   * pressed before the page registers is dropped. */
  onTextSize?: (callback: (change: TextSizeChange) => void) => void;
  /** Read a browser tab's page for an agent: `guestId` is its `<webview>`'s `getWebContentsId()`.
   * The window reads only a page on this machine's loopback, and answers why when it does not.
   * Absent in a real browser, whose frames cannot be read. */
  readBrowserTab?: (guestId: number, kind: BrowserReadKind) => Promise<BrowserReadReplyDto>;
  /** Register what the leader chord does when a browser tab's page has the keyboard: as with
   * `onTextSize`, the window reads it there and passes it on. The callback replaces any earlier one. */
  onLeader?: (callback: () => void) => void;
  /** The window can show a change's browser tabs in an Electron `<webview>`, which loads any site
   * in a profile of its own (apps/desktop/src/electron/webview.ts). Absent — a real browser — the
   * page frames them in an iframe, which a site may refuse. */
  webview?: boolean;
  /** Open a web page in the system's browser: a browser tab's "open in browser". The window keeps
   * localhost links as its own, so a dev server's page cannot be opened through a plain link. */
  openExternal?: (url: string) => void;
};
