import { describe, expect, test } from "bun:test";
import { commandOf, type KeyPress } from "../src/keymap.ts";

const press = (key: string, code: string, mods: Partial<KeyPress> = {}): KeyPress => ({
  key,
  code,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("commandOf", () => {
  test("the clipboard chords are the same with Ctrl and with Meta (Cmd, Super)", () => {
    for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
      expect(commandOf(press("c", "KeyC", mod))).toEqual({ type: "copy" });
      expect(commandOf(press("x", "KeyX", mod))).toEqual({ type: "cut" });
      expect(commandOf(press("v", "KeyV", mod))).toEqual({ type: "paste" });
    }
  });

  test("the chords are matched by position, not by the layout's letter", () => {
    expect(commandOf(press("j", "KeyC", { metaKey: true }))).toEqual({ type: "copy" });
  });

  test("Ctrl and Meta together, or with Shift, are not the clipboard", () => {
    expect(commandOf(press("c", "KeyC", { ctrlKey: true, metaKey: true }))).toBeUndefined();
    expect(commandOf(press("C", "KeyC", { ctrlKey: true, shiftKey: true }))).toBeUndefined();
  });

  test("the tree's plain keys", () => {
    expect(commandOf(press("ArrowDown", "ArrowDown"))).toEqual({
      type: "cursor",
      key: "down",
      extend: false,
    });
    expect(commandOf(press("ArrowLeft", "ArrowLeft"))).toEqual({
      type: "cursor",
      key: "left",
      extend: false,
    });
    expect(commandOf(press("Home", "Home"))).toEqual({ type: "cursor", key: "home", extend: false });
    expect(commandOf(press("Enter", "Enter"))).toEqual({ type: "open" });
    expect(commandOf(press("F2", "F2"))).toEqual({ type: "rename" });
    expect(commandOf(press("Delete", "Delete"))).toEqual({ type: "delete" });
    expect(commandOf(press("Escape", "Escape"))).toEqual({ type: "escape" });
  });

  test("the menu: Shift+F10 or the Menu key", () => {
    expect(commandOf(press("F10", "F10", { shiftKey: true }))).toEqual({ type: "menu" });
    expect(commandOf(press("ContextMenu", "ContextMenu"))).toEqual({ type: "menu" });
    expect(commandOf(press("F10", "F10"))).toBeUndefined();
  });

  test("a printable character is typeahead; a chord with it is not", () => {
    expect(commandOf(press("r", "KeyR"))).toEqual({ type: "typeahead", character: "r" });
    expect(commandOf(press("R", "KeyR", { shiftKey: true }))).toEqual({ type: "typeahead", character: "R" });
    expect(commandOf(press("n", "KeyN", { ctrlKey: true }))).toBeUndefined();
    expect(commandOf(press(" ", "Space"))).toBeUndefined();
    expect(commandOf(press("Shift", "ShiftLeft", { shiftKey: true }))).toBeUndefined();
  });

  test("Shift extends along the rows only, and Ctrl/Cmd+A selects all", () => {
    expect(commandOf(press("ArrowDown", "ArrowDown", { shiftKey: true }))).toEqual({
      type: "cursor",
      key: "down",
      extend: true,
    });
    expect(commandOf(press("ArrowLeft", "ArrowLeft", { shiftKey: true }))).toEqual({
      type: "cursor",
      key: "left",
      extend: false,
    });
    for (const mod of [{ ctrlKey: true }, { metaKey: true }])
      expect(commandOf(press("a", "KeyA", mod))).toEqual({ type: "selectAll" });
  });
});
