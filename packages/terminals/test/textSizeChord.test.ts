import { expect, test } from "bun:test";
import { textSizeChord } from "../src/model.ts";

type KeyEvent = Parameters<typeof textSizeChord>[0];

const ctrl = (key: string, code: string, over: Partial<KeyEvent> = {}): KeyEvent => ({
  key,
  code,
  ctrlKey: true,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

test("the text-size chords on a US keyboard, with Ctrl or Cmd", () => {
  expect(textSizeChord(ctrl("=", "Equal"))).toBe("larger");
  expect(textSizeChord(ctrl("+", "Equal", { shiftKey: true }))).toBe("larger");
  expect(textSizeChord(ctrl("-", "Minus"))).toBe("smaller");
  expect(textSizeChord(ctrl("0", "Digit0"))).toBe("reset");
  expect(textSizeChord(ctrl("-", "Minus", { ctrlKey: false, metaKey: true }))).toBe("smaller");
});

test("the numpad and other layouts", () => {
  expect(textSizeChord(ctrl("+", "NumpadAdd"))).toBe("larger");
  expect(textSizeChord(ctrl("-", "NumpadSubtract"))).toBe("smaller");
  expect(textSizeChord(ctrl("0", "Numpad0"))).toBe("reset");
  // German: + is right of Ü, - is left of the right Shift.
  expect(textSizeChord(ctrl("+", "BracketRight"))).toBe("larger");
  expect(textSizeChord(ctrl("-", "Slash"))).toBe("smaller");
  // French: - is on the 6, and the 0 key types à without Shift.
  expect(textSizeChord(ctrl("-", "Digit6"))).toBe("smaller");
  expect(textSizeChord(ctrl("à", "Digit0"))).toBe("reset");
});

test("what belongs to the shell or to typing is not a chord", () => {
  // Ctrl+_ is readline's undo.
  expect(textSizeChord(ctrl("_", "Minus", { shiftKey: true }))).toBeUndefined();
  // Dvorak's [ sits on the US minus: Ctrl+[ is Escape.
  expect(textSizeChord(ctrl("[", "Minus"))).toBeUndefined();
  // Ctrl+Alt is AltGr.
  expect(textSizeChord(ctrl("+", "Equal", { altKey: true }))).toBeUndefined();
  // The numpad's Insert, with Num Lock off.
  expect(textSizeChord(ctrl("Insert", "Numpad0"))).toBeUndefined();
  expect(textSizeChord(ctrl("-", "Minus", { ctrlKey: false }))).toBeUndefined();
});
