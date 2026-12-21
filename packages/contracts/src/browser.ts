/** A change's browser tabs on the wire: web pages kept with the change beside its terminal windows,
 * shown where the terminal shows and switched to from the same row.
 *
 * A browser tab is not a host session: it is a remembered address the page renders (an Electron
 * `<webview>` in the app, an iframe in a browser). The tabs belong to a change and live in its
 * directory (`browser-tabs.json`), so every device and a restart see the same ones. The page, the
 * CLI and an agent's `browser` tool open, rename, place and close them through the same routes. */
import { Schema } from "effect";

import { WINDOW_TITLE_MAX } from "./terminal.ts";

/** The longest address a tab keeps. */
export const BROWSER_URL_MAX = 2048;
/** The longest name a tab can be given, or keeps from its page: a window's cap. */
export const BROWSER_TITLE_MAX = WINDOW_TITLE_MAX;

export const BrowserTabSchema = Schema.Struct({
  /** Stable within the change, never reused: `b1`, `b2`, … */
  id: Schema.String,
  /** Where the tab is: an `http:` or `https:` address. Follows the page as it navigates. */
  url: Schema.String,
  /** The name the user gave the tab. Wins over the page's own title. */
  title: Schema.optionalKey(Schema.String),
  /** The title the page itself reported, as it was last shown. */
  pageTitle: Schema.optionalKey(Schema.String),
  /** Where the tab sits among the change's terminal windows: right after the window with this id,
   * or before the first window (`null`). Absent: after every window, where a tab opens. A tab whose
   * window has closed sits there too. */
  after: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type BrowserTabDto = typeof BrowserTabSchema.Type;

/** A change's browser tabs, in the row's order. */
export const ChangeBrowserTabsSchema = Schema.Struct({ tabs: Schema.Array(BrowserTabSchema) });
export type ChangeBrowserTabsDto = typeof ChangeBrowserTabsSchema.Type;

/** Open a tab at the end of the change's row. */
export const BrowserOpenRequestSchema = Schema.Struct({ url: Schema.String });
export type BrowserOpenRequestDto = typeof BrowserOpenRequestSchema.Type;

/** The tab just opened, and the change's tabs with it. */
export const BrowserOpenedSchema = Schema.Struct({
  tab: BrowserTabSchema,
  tabs: Schema.Array(BrowserTabSchema),
});
export type BrowserOpenedDto = typeof BrowserOpenedSchema.Type;

/** Change one tab. `url` and `pageTitle` are what the page reports as it navigates; `title` is the
 * user's name for it, and an empty one clears it back to the page's own. */
export const BrowserUpdateRequestSchema = Schema.Struct({
  url: Schema.optionalKey(Schema.String),
  pageTitle: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
});
export type BrowserUpdateRequestDto = typeof BrowserUpdateRequestSchema.Type;

/** One tab's place in the row: which window it follows (see `BrowserTabSchema.after`). */
export const BrowserPlacementSchema = Schema.Struct({
  id: Schema.String,
  after: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type BrowserPlacementDto = typeof BrowserPlacementSchema.Type;

/** Place tabs in the row: the listed tabs in this order, each after the window it names. A tab not
 * listed (one opened meanwhile) keeps its own place, after the listed ones. */
export const BrowserPlaceRequestSchema = Schema.Struct({ order: Schema.Array(BrowserPlacementSchema) });
export type BrowserPlaceRequestDto = typeof BrowserPlaceRequestSchema.Type;

/** An address as typed, made into one a tab can open, or why it cannot be. A bare host
 * (`localhost:3000`, `example.com/docs`) is completed with `http://` for a local host and
 * `https://` for any other; anything but `http:` and `https:` is refused, so a tab never opens a
 * file, a script or the app's own internals. */
export const completeBrowserUrl = (
  typed: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string } => {
  const trimmed = typed.trim();
  if (trimmed === "") return { ok: false, reason: "the address is empty" };
  if (trimmed.length > BROWSER_URL_MAX) {
    return { ok: false, reason: `the address is longer than ${BROWSER_URL_MAX} characters` };
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(trimmed);
  const candidate = hasScheme ? trimmed : `${localHost(trimmed) ? "http" : "https"}://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: `not an address: ${trimmed}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: `only http and https pages open in a tab, not ${parsed.protocol}` };
  }
  if (parsed.hostname === "") return { ok: false, reason: `not an address: ${trimmed}` };
  return { ok: true, url: parsed.href };
};

/** Whether a scheme-less address names this machine or a private one, which a dev server answers
 * over plain http. */
const localHost = (typed: string): boolean => {
  const host = (typed.split(/[/?#]/, 1)[0] ?? "").replace(/:\d+$/, "").toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    /^127\.\d+\.\d+\.\d+$/.test(host) ||
    /^10\.\d+\.\d+\.\d+$/.test(host) ||
    /^192\.168\.\d+\.\d+$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host)
  );
};

/** What a tab is called: the user's name, the page's title, or where it is. */
export const browserTabLabel = (tab: BrowserTabDto): string => {
  if (tab.title !== undefined && tab.title !== "") return tab.title;
  if (tab.pageTitle !== undefined && tab.pageTitle !== "") return tab.pageTitle;
  try {
    return new URL(tab.url).host || tab.url;
  } catch {
    return tab.url;
  }
};

/** What an agent reads of a tab: a picture of the page, or its text. Only the app's window holds the
 * page, so the server asks a window that shows the change (`browser-reads` on the stream), and that
 * window answers. Only pages on this machine's loopback are read: the tabs' profile holds the user's
 * sign-ins, and a dev server is what an agent has to check. */
export const BrowserReadKindSchema = Schema.Literals(["screenshot", "text"]);
export type BrowserReadKind = typeof BrowserReadKindSchema.Type;

/** An agent asks to read one tab. */
export const BrowserReadRequestSchema = Schema.Struct({ kind: BrowserReadKindSchema });
export type BrowserReadRequestDto = typeof BrowserReadRequestSchema.Type;

/** What an agent gets back: where the picture was saved, or the page's text. */
export const BrowserReadResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("screenshot"),
    url: Schema.String,
    /** The PNG, saved in the change's directory for the agent to open. */
    path: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    url: Schema.String,
    title: Schema.String,
    text: Schema.String,
    /** The page had more text than a read returns: `text` is its start. */
    truncated: Schema.Boolean,
  }),
]);
export type BrowserReadResultDto = typeof BrowserReadResultSchema.Type;

/** One read waiting for a window to answer it. */
export const BrowserPendingReadSchema = Schema.Struct({
  request: Schema.String,
  tab: Schema.String,
  kind: BrowserReadKindSchema,
});
export type BrowserPendingReadDto = typeof BrowserPendingReadSchema.Type;

export const BrowserPendingReadsSchema = Schema.Struct({ reads: Schema.Array(BrowserPendingReadSchema) });
export type BrowserPendingReadsDto = typeof BrowserPendingReadsSchema.Type;

/** A window's answer to one read: the page as it is, or why the window would not read it. */
export const BrowserReadReplySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("screenshot"), url: Schema.String, png: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    url: Schema.String,
    title: Schema.String,
    text: Schema.String,
    truncated: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), reason: Schema.String }),
]);
export type BrowserReadReplyDto = typeof BrowserReadReplySchema.Type;
