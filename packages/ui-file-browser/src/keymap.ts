/**
 * The tree's own keys: a key event to the command it means. Only plain keys and the clipboard
 * chords live here; the rest (new file, new folder, the address bar, the filter) is reached through
 * the host's leader, which lays its keycaps on the browser's controls.
 *
 * Shift with ↑ ↓ Home End extends the selection; Ctrl/Cmd+A selects every drawn row.
 *
 * The clipboard chords take Ctrl or Meta alike, so Cmd+C on macOS and Ctrl+C or Super+C on Linux
 * do the same thing. They are matched on `code`, not `key`, so a keyboard layout cannot move them.
 */

export type TreeCommand =
  | {
      readonly type: "cursor";
      readonly key: "up" | "down" | "home" | "end" | "left" | "right";
      /** Shift held: the selection grows from its anchor to where the cursor goes. */
      readonly extend: boolean;
    }
  | { readonly type: "selectAll" }
  | { readonly type: "open" }
  | { readonly type: "rename" }
  | { readonly type: "delete" }
  | { readonly type: "copy" }
  | { readonly type: "cut" }
  | { readonly type: "paste" }
  | { readonly type: "escape" }
  | { readonly type: "menu" }
  | { readonly type: "typeahead"; readonly character: string };

/** The parts of a keyboard event the keymap reads. */
export type KeyPress = {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
};

const CURSOR_KEYS: Readonly<Record<string, Extract<TreeCommand, { type: "cursor" }>["key"]>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "home",
  End: "end",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** The clipboard chord a press is, if it is one (Ctrl or Meta with C, X or V and nothing else), or
 * Ctrl/Cmd+A, which selects every drawn row. */
export const clipboardCommand = (press: KeyPress): TreeCommand | undefined => {
  if (press.ctrlKey === press.metaKey || press.shiftKey || press.altKey) return undefined;
  switch (press.code) {
    case "KeyC":
      return { type: "copy" };
    case "KeyX":
      return { type: "cut" };
    case "KeyV":
      return { type: "paste" };
    case "KeyA":
      return { type: "selectAll" };
    default:
      return undefined;
  }
};

export const commandOf = (press: KeyPress): TreeCommand | undefined => {
  const clipboard = clipboardCommand(press);
  if (clipboard !== undefined) return clipboard;
  if (
    press.key === "ContextMenu" ||
    (press.key === "F10" && press.shiftKey && !press.ctrlKey && !press.metaKey)
  )
    return { type: "menu" };
  if (press.ctrlKey || press.metaKey || press.altKey) return undefined;
  const cursor = CURSOR_KEYS[press.key];
  // Shift extends only along the rows; Shift with ← → moves as ← → do.
  if (cursor !== undefined)
    return { type: "cursor", key: cursor, extend: press.shiftKey && cursor !== "left" && cursor !== "right" };
  switch (press.key) {
    case "Enter":
      return { type: "open" };
    case "F2":
      return { type: "rename" };
    case "Delete":
      return { type: "delete" };
    case "Escape":
      return { type: "escape" };
  }
  // A printable character: one code point, not a named key like "Shift" or "Tab".
  if ([...press.key].length === 1 && press.key !== " ") return { type: "typeahead", character: press.key };
  return undefined;
};
