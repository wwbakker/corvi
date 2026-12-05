/**
 * The app as the terminal pane sees it: the monospace stack Settings → Appearance chooses, the
 * bundled icon font, and the cookie jar this device's preferences live in (`prefs.ts`).
 */
import type { TerminalPage } from "@corvi/ui-terminal/page";
import { loadSymbolsFont, monoFontStack } from "./monoFont.ts";
import { getPref, setPref } from "./prefs.ts";

export const terminalPage: TerminalPage = { fontFamily: monoFontStack, loadSymbolsFont, getPref, setPref };
