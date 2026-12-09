/**
 * What a browser tab's `<webview>` guest may be: the rules `webview.ts` applies as the page attaches
 * one. Plain functions over the values Electron hands `will-attach-webview`, with no `electron`
 * import, so they are tested as they are (test/desktopWebview.test.ts).
 */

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
