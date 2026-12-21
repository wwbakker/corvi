/**
 * What a browser tab's `<webview>` guest may be: the rules `webview.ts` applies as the page attaches
 * one. Plain functions over the values Electron hands `will-attach-webview`, with no `electron`
 * import, so they are tested as they are (test/desktopWebview.test.ts).
 */

import { isLeaderChord } from "@corvi/web/leader-chord";
import { textSizeChord, type TextSizeChange } from "@corvi/web/text-size";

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

/** Whether an agent may read the page at this address (a screenshot, its text): only a page served
 * from this machine's loopback or from a private address on its network (10.x, 172.16–31.x,
 * 192.168.x, an IPv6 unique local address), by the address itself, not a name it resolves to. The
 * tabs' profile holds the user's sign-ins; a dev server is what an agent has to check, and a
 * signed-in site on the internet is never read for it. */
export const agentMayRead = (url: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "[::1]") return true;
  if (/^\[f[cd][0-9a-f]{2}:[0-9a-f:.]*\]$/.test(host)) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (ipv4 === null) return false;
  const [first, second] = [Number(ipv4[1]), Number(ipv4[2])];
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
};

/** The first frame of a page an agent may not read, or undefined when every one is the page's own
 * kind: on the loopback or a private address, or a document of no address (`about:blank`, `about:srcdoc`). A screenshot
 * shows every frame, so a local page framing a signed-in site is not read either. */
export const unreadableFrame = (frameUrls: readonly string[]): string | undefined =>
  frameUrls.find(
    (url) => url !== "" && url !== "about:blank" && url !== "about:srcdoc" && !agentMayRead(url),
  );

/** The most text a read of a page returns. */
export const READ_TEXT_MAX = 200_000;

/** The parts of Electron's `Input` a chord is read from. */
export type GuestInput = {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly control: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly isComposing: boolean;
};

/** The text size a key pressed in a guest asks for, or undefined when it is the guest's own. */
export const guestTextSize = (input: GuestInput): TextSizeChange | undefined =>
  input.type === "keyDown"
    ? textSizeChord({
        key: input.key,
        code: input.code,
        ctrlKey: input.control,
        metaKey: input.meta,
        altKey: input.alt,
        shiftKey: input.shift,
        isComposing: input.isComposing,
      })
    : undefined;

/** Whether a key pressed in a guest is the leader chord, which is the page's and not the guest's.
 * Its repeats are too: the caller passes on the first press only. */
export const guestLeader = (input: GuestInput): boolean =>
  input.type === "keyDown" &&
  !input.isComposing &&
  isLeaderChord({
    code: input.code,
    ctrlKey: input.control,
    metaKey: input.meta,
    altKey: input.alt,
    shiftKey: input.shift,
  });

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

/** How the browser tabs introduce themselves: as the Chrome they are built on, the way Chrome
 * itself does (major version only). Electron's own string names Electron and the app, which sign-in
 * pages (Google's, Microsoft's) refuse as an embedded browser. */
export const chromeUserAgent = (platform: string, chromeVersion: string): string => {
  const major = chromeVersion.split(".")[0] || "0";
  const system =
    platform === "darwin"
      ? "Macintosh; Intel Mac OS X 10_15_7"
      : platform === "win32"
        ? "Windows NT 10.0; Win64; x64"
        : "X11; Linux x86_64";
  return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
};
