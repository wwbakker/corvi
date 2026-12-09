/**
 * The app as the terminal pane sees it: the monospace stack Settings → Appearance chooses, the
 * bundled icon font, the cookie jar this device's preferences live in (`prefs.ts`), and where a
 * link goes (`browser/client/links.ts`, by the terminal's link setting).
 */
import type { TerminalPaneHost } from "../terminalSlot.ts";
import { canOpenInTab, followLink, linkClicks, openExternal, openInTab } from "../browser/client/links.ts";
import { loadSymbolsFont, monoFontStack } from "./monoFont.ts";
import { getPref, setPref } from "./prefs.ts";

/** What a left click on a terminal link does, in the tooltip's words. */
export const terminalClickHint = (): string | undefined => {
  const click = linkClicks().terminal;
  if (click === "none") return undefined;
  return click === "tab" && canOpenInTab() ? "Click to open in a Corvi tab" : "Click to open in your browser";
};

export const terminalPage: TerminalPaneHost = {
  fontFamily: monoFontStack,
  loadSymbolsFont,
  getPref,
  setPref,
  links: {
    click: (url) => followLink(url, linkClicks().terminal),
    clickHint: terminalClickHint,
    openInTab,
    canOpenInTab,
    openExternal,
  },
};
