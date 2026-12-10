/**
 * The two text sizes this device keeps: the terminal's font size, and the interface size, which
 * scales the whole app window (terminal included).
 *
 * Like the theme and the monospace font they are cookies (`prefs.ts`), not settings in the config
 * file, and apply at once. The interface size needs the window's zoom (`CorviHost.setZoom`); a real
 * browser has a zoom of its own, so there the page neither offers one nor takes its keys.
 */
import { useEffect, useSyncExternalStore } from "react";
import { textSizeChord, type TextSizeChange } from "@corvi/terminals/model";
import type { TerminalPaneFontSize } from "../terminalSlot.ts";
import { hostOf } from "./host.ts";
import { getPref, setPref } from "./prefs.ts";

const TERMINAL_KEY = "corvi:terminal-font-size";
const INTERFACE_KEY = "corvi:interface-size";

const TERMINAL_MIN = 8;
const TERMINAL_MAX = 32;
const TERMINAL_INITIAL = 13;

export const terminalFontSize: TerminalPaneFontSize = {
  min: TERMINAL_MIN,
  max: TERMINAL_MAX,
  initial: TERMINAL_INITIAL,
  read: () => {
    const stored = Number(getPref(TERMINAL_KEY));
    return Number.isInteger(stored) && stored >= TERMINAL_MIN && stored <= TERMINAL_MAX
      ? stored
      : TERMINAL_INITIAL;
  },
  save: (size) => setPref(TERMINAL_KEY, String(size)),
};

/** The interface sizes offered, in percent. */
export const INTERFACE_SIZES: readonly number[] = [80, 90, 100, 110, 125, 150, 175, 200];
export const INTERFACE_INITIAL = 100;

/** Whether this page can scale its window. */
export const canResizeInterface = (): boolean => hostOf()?.setZoom !== undefined;

/** The interface size in use, in percent; always 100 where the page cannot scale its window. */
export const interfaceSize = (): number => {
  if (!canResizeInterface()) return INTERFACE_INITIAL;
  const stored = Number(getPref(INTERFACE_KEY));
  return INTERFACE_SIZES.includes(stored) ? stored : INTERFACE_INITIAL;
};

const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useInterfaceSize = (): number => useSyncExternalStore(subscribe, interfaceSize);

/** Apply the stored interface size: before the first render, so the page is laid out once. */
export const applyStoredInterfaceSize = (): void => {
  hostOf()?.setZoom?.(interfaceSize() / 100);
};

export const changeInterfaceSize = (change: TextSizeChange): void => {
  if (!canResizeInterface()) return;
  const at = INTERFACE_SIZES.indexOf(interfaceSize());
  const next =
    change === "reset" ? INTERFACE_INITIAL : INTERFACE_SIZES[change === "larger" ? at + 1 : at - 1];
  if (next === undefined) return;
  setPref(INTERFACE_KEY, String(next));
  applyStoredInterfaceSize();
  for (const listener of listeners) listener();
};

/** The text-size chords outside the terminal, which takes its own before they get here. */
export function useInterfaceSizeChords(): void {
  useEffect(() => {
    if (!canResizeInterface()) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const change = textSizeChord(event);
      if (change === undefined) return;
      event.preventDefault();
      changeInterfaceSize(change);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
