/**
 * The app as the terminal pane sees it: the monospace stack Settings → Appearance chooses, the
 * bundled icon font, and the cookie jar this device's preferences live in (`prefs.ts`).
 */
import type { TerminalPaneHost } from "../terminalSlot.ts";
import { loadSymbolsFont, monoFontStack } from "./monoFont.ts";
import { getPref, setPref } from "./prefs.ts";

export const terminalPage: TerminalPaneHost = {
  fontFamily: monoFontStack,
  loadSymbolsFont,
  getPref,
  setPref,
};
