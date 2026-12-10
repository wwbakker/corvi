/**
 * The app as the terminal pane sees it: the monospace stack Settings → Appearance chooses, the
 * bundled icon font, this device's terminal text size (`textSize.ts`), and where a link goes
 * (`browser/client/links.ts`, by the terminal's link setting).
 */
import type { TerminalPaneHost } from "../terminalSlot.ts";
import { canOpenInTab, followLink, linkClicks, openExternal, openInTab } from "../browser/client/links.ts";
import { loadSymbolsFont, monoFontStack } from "./monoFont.ts";
import { terminalFontSize } from "./textSize.ts";

/** What a left click on a terminal link does, in the tooltip's words. */
export const terminalClickHint = (): string | undefined => {
  const click = linkClicks().terminal;
  if (click === "none") return undefined;
  return click === "tab" && canOpenInTab() ? "Click to open in a Corvi tab" : "Click to open in your browser";
};

export const terminalPage: TerminalPaneHost = {
  fontFamily: monoFontStack,
  loadSymbolsFont,
  fontSize: terminalFontSize,
  links: {
    click: (url) => followLink(url, linkClicks().terminal),
    clickHint: terminalClickHint,
    openInTab,
    canOpenInTab,
    openExternal,
  },
};
