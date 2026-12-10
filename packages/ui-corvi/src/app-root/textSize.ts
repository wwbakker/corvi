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

/** A size that moves along fixed steps; what the terminal slot asks of its font size. */
export type SteppedSize = TerminalPaneFontSize;

/** A size kept in the cookie `key`. The cookie is read once: another tab may write a newer size, and
 * a step from that one could go the wrong way from what this page shows. */
export const steppedSize = (key: string, steps: readonly number[], initial: number): SteppedSize => {
  let size: number | undefined;
  const listeners = new Set<() => void>();
  const read = (): number => {
    if (size === undefined) {
      const stored = Number(getPref(key));
      size = steps.includes(stored) ? stored : initial;
    }
    return size;
  };
  /** The size a change leads to; the size itself at a limit. */
  const after = (change: TextSizeChange): number => {
    if (change === "reset") return initial;
    return steps[steps.indexOf(read()) + (change === "larger" ? 1 : -1)] ?? read();
  };
  return {
    read,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    can: (change) => after(change) !== read(),
    change: (change) => {
      const next = after(change);
      if (next === read()) return;
      size = next;
      setPref(key, String(next));
      for (const listener of listeners) listener();
    },
  };
};

export const useSteppedSize = (size: SteppedSize): number => useSyncExternalStore(size.subscribe, size.read);

/** In CSS pixels: every whole size from 8 to 32. */
export const terminalFontSize: SteppedSize = steppedSize(
  "corvi:terminal-font-size",
  Array.from({ length: 25 }, (_, step) => 8 + step),
  13,
);

const storedInterfaceSize: SteppedSize = steppedSize(
  "corvi:interface-size",
  [80, 90, 100, 110, 125, 150, 175, 200],
  100,
);

/** Whether this page can scale its window. */
export const canResizeInterface = (): boolean => hostOf()?.setZoom !== undefined;

/** In percent; always 100 where the page cannot scale its window. */
export const interfaceSize: SteppedSize = {
  read: () => (canResizeInterface() ? storedInterfaceSize.read() : 100),
  subscribe: storedInterfaceSize.subscribe,
  can: (change) => canResizeInterface() && storedInterfaceSize.can(change),
  change: (change) => {
    if (!canResizeInterface()) return;
    storedInterfaceSize.change(change);
    applyInterfaceSize();
  },
};

/** Scale the window to the interface size: also before the first render, so the page is laid out
 * once. */
export const applyInterfaceSize = (): void => {
  hostOf()?.setZoom?.(interfaceSize.read() / 100);
};

/** The text-size chords outside the terminal, which takes its own before they get here: the page's,
 * and those the window passes on from a browser tab. */
export function useInterfaceSizeChords(): void {
  useEffect(() => {
    if (!canResizeInterface()) return;
    hostOf()?.onTextSize?.(interfaceSize.change);
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const change = textSizeChord(event);
      if (change === undefined) return;
      event.preventDefault();
      interfaceSize.change(change);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
