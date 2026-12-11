/**
 * Who has the keyboard on a change's page. While the terminal is on screen it does, unless something
 * else has a claim to it: an open dialog, a field you type in, text you just selected, or a control you
 * reached with Tab. The view beside the terminal has no claim beyond its fields. A control that is pressed, removed or closed
 * needs no code of its own to give the keyboard back.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { modalOpen } from "../../app-root/keyboard/confirmShortcut.ts";

/** The `input` types that are pressed or dragged rather than typed in. */
const PRESSED_INPUTS: ReadonlySet<string> = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** Whether an element takes what is typed: a field, an editor, or a web page in a frame. */
const takesTyping = (element: Element): boolean => {
  if (element instanceof HTMLInputElement) return !PRESSED_INPUTS.has(element.type);
  if (element instanceof HTMLElement && element.isContentEditable) return true;
  return element.matches("textarea, select, iframe, webview");
};

const focusIsNowhere = (): boolean => {
  const active = document.activeElement;
  return active === null || active === document.body || active === document.documentElement;
};

/** Whether the press that landed on `pressed` selected text there. Focusing the terminal would clear
 * the selection before it can be copied. */
const selectedFrom = (pressed: Node | null): boolean => {
  const selection = document.getSelection();
  if (pressed === null || selection === null || selection.isCollapsed) return false;
  return selection.getRangeAt(0).intersectsNode(pressed);
};

/** Gives the terminal the keyboard whenever nothing else has a claim to it. `shown` is whether there
 * is a terminal on screen to give it to. */
export const useTerminalKeyboard = (
  shown: boolean,
): {
  /** For the pane: it takes the focus each time this changes. */
  readonly focusRequest: number;
  /** Go to the terminal, whatever has the keyboard now; once an open dialog has closed. */
  readonly giveTerminalKeyboard: () => void;
} => {
  const [focusRequest, setFocusRequest] = useState(0);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  /** Asked for while a dialog was open: the page behind a modal cannot be focused. */
  const askedFor = useRef(false);

  const giveTerminalKeyboard = useCallback((): void => {
    if (modalOpen()) askedFor.current = true;
    else setFocusRequest((n) => n + 1);
  }, []);

  useEffect(() => {
    /** What the mouse pressed, until that press is decided: a selection it made has no say in what
     * happens after. */
    let pressed: Node | null = null;
    let mouseDown = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Whether a control that has the focus gives it up, or only focus that is nowhere is moved. */
    let fromControls = false;

    const decide = (): void => {
      timer = undefined;
      const controlsToo = fromControls;
      fromControls = false;
      // Focusing the terminal with the button still down would end a drag selection: the release decides.
      const held = mouseDown;
      const released = held ? null : pressed;
      if (!held) pressed = null;
      if (modalOpen()) return;
      if (askedFor.current) {
        askedFor.current = false;
        setFocusRequest((n) => n + 1);
        return;
      }
      if (!shownRef.current || held || selectedFrom(released)) return;
      const active = document.activeElement;
      if (!focusIsNowhere() && (!controlsToo || (active !== null && takesTyping(active)))) return;
      setFocusRequest((n) => n + 1);
    };
    /** Decide once the event's handlers have run and React has drawn what they changed: a field or a
     * dialog they opened has the focus by then. */
    const decideSoon = (controlsToo: boolean): void => {
      fromControls ||= controlsToo;
      timer ??= setTimeout(decide, 0);
    };

    const onFocusOut = (): void => decideSoon(false);
    const onMouseDown = (event: MouseEvent): void => {
      mouseDown = true;
      pressed = event.target instanceof Node ? event.target : null;
    };
    const onRelease = (): void => {
      mouseDown = false;
      decideSoon(true);
    };
    // A release the window never hears (the pointer let go over another window) ends the press too.
    const onBlur = (): void => {
      mouseDown = false;
    };
    const onClose = (event: Event): void => {
      if (event.target instanceof HTMLDialogElement) decideSoon(true);
    };
    // Capture: `close` does not bubble, and a control may stop the others.
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("mouseup", onRelease, true);
    // A dragged link or image ends without a mouseup.
    document.addEventListener("dragend", onRelease, true);
    document.addEventListener("close", onClose, true);
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("mouseup", onRelease, true);
      document.removeEventListener("dragend", onRelease, true);
      document.removeEventListener("close", onClose, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  return { focusRequest, giveTerminalKeyboard };
};
