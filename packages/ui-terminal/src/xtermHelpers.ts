/**
 * Pure and DOM helpers for the browser xterm.js instance: theme color reads, custom viewport
 * fitting, selection clamping, clipboard writing, and persisted font-size preferences.
 */
import type { ITheme, Terminal } from "@xterm/xterm";
import { BrowserClipboardProvider } from "@xterm/addon-clipboard";
import type { TerminalPage } from "./page.ts";

/** How much scrollback the page keeps: matches the server serializer so resume is whole. */
export const SCROLLBACK = 5000;

/** Show the cursor after an empty reset (`term.reset()` does not clear DECTCEM). */
export const SHOW_CURSOR = "\x1b[?25h";

/** How long a redraw nudge keeps the pty one column narrower. */
export const REDRAW_NUDGE_MS = 150;

export const FONT_SIZE_KEY = "corvi:terminal-font-size";
export const FONT_SIZE_DEFAULT = 13;
export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 32;

export const readFontSize = (page: TerminalPage): number => {
  const value = Number(page.getPref(FONT_SIZE_KEY));
  return Number.isInteger(value) && value >= FONT_SIZE_MIN && value <= FONT_SIZE_MAX
    ? value
    : FONT_SIZE_DEFAULT;
};

export const saveFontSize = (page: TerminalPage, size: number): void => {
  page.setPref(FONT_SIZE_KEY, String(size));
};

/** Copy the terminal's selection to the system clipboard. */
export const copySelection = async (term: Terminal): Promise<void> => {
  const selection = term.getSelection();
  if (!selection) return;
  await navigator.clipboard.writeText(selection).catch(() => undefined);
};

/** Clamp a selection end (exclusive) to its last non-empty cell, or undefined if blank. */
export const clampSelectionEnd = (
  term: Terminal,
  start: { readonly x: number; readonly y: number },
  end: { readonly x: number; readonly y: number },
): { readonly x: number; readonly y: number } | undefined => {
  const buffer = term.buffer.active;
  for (let y = end.y; y >= start.y; y--) {
    const line = buffer.getLine(y);
    if (line === undefined) continue;
    const lastX = y === end.y ? end.x - 1 : line.length - 1;
    for (let x = lastX; x >= (y === start.y ? start.x : 0); x--) {
      const cell = line.getCell(x);
      if (cell !== undefined && cell.getChars().trim() !== "") return { x: x + 1, y };
    }
  }
  return undefined;
};

const themeColor = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Build an xterm theme from the active stylesheet tokens. */
export const terminalTheme = (): ITheme => ({
  background: themeColor("--well"),
  foreground: themeColor("--text"),
  cursor: themeColor("--text"),
  cursorAccent: themeColor("--well"),
});

type CellSize = { readonly width: number; readonly height: number };
type RenderService = {
  readonly dimensions: { readonly css: { readonly cell: CellSize } };
  readonly clear: () => void;
};

const renderService = (term: Terminal): RenderService | undefined =>
  (term as unknown as { readonly _core?: { readonly _renderService?: RenderService } })._core?._renderService;

/** Fit the grid to the host's full width without subtracting xterm v6's overlay scrollbar gutter. */
export const fitTerminal = (term: Terminal): void => {
  const element = term.element;
  const parent = element?.parentElement;
  if (!element || !parent) return;
  const renderer = renderService(term);
  const cell = renderer?.dimensions.css.cell;
  if (renderer === undefined || cell === undefined || cell.width === 0 || cell.height === 0) return;
  const parentStyle = window.getComputedStyle(parent);
  const parentWidth = Math.max(0, parseInt(parentStyle.getPropertyValue("width"), 10));
  const parentHeight = parseInt(parentStyle.getPropertyValue("height"), 10);
  const style = window.getComputedStyle(element);
  const paddingWidth =
    parseInt(style.getPropertyValue("padding-left"), 10) +
    parseInt(style.getPropertyValue("padding-right"), 10);
  const paddingHeight =
    parseInt(style.getPropertyValue("padding-top"), 10) +
    parseInt(style.getPropertyValue("padding-bottom"), 10);
  const cols = Math.max(2, Math.floor((parentWidth - paddingWidth) / cell.width));
  const rows = Math.max(1, Math.floor((parentHeight - paddingHeight) / cell.height));
  if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
  if (term.cols === cols && term.rows === rows) return;
  renderer.clear();
  term.resize(cols, rows);
};

/** Clipboard provider for OSC 52 writes that accepts empty/`c` selection and swallows failures. */
export class QuietClipboardProvider extends BrowserClipboardProvider {
  override writeText(selection: string, text: string): Promise<void> {
    if (selection !== "" && selection !== "c") return Promise.resolve();
    return navigator.clipboard.writeText(text).catch(() => undefined);
  }
}
