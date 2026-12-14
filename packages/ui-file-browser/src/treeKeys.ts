/**
 * The tree's keys on a view: the command a key press is (`keymap.ts`), whether the tree takes it,
 * and what it does to the view.
 */
import type { KeyboardEvent, RefObject } from "react";
import { escapeIsTree, type Action, type ViewState } from "./browserState.ts";
import type { EntryActions } from "./entryActions.ts";
import { commandOf, type TreeCommand } from "./keymap.ts";
import type { Clip } from "./operations.ts";
import type { FileEntry } from "./provider.ts";
import { moveCursor, typeahead, type Row } from "./treeModel.ts";

export type TreeKeysView = {
  readonly state: ViewState;
  readonly rows: readonly Row[];
  readonly cursorEntry: FileEntry | null;
  readonly clip: Clip | null;
  readonly directoriesOnly: boolean;
  /** What typeahead has gathered, and when its last letter came. */
  readonly typed: RefObject<{ readonly text: string; readonly at: number }>;
  readonly actions: EntryActions;
  readonly dispatch: (action: Action) => void;
  readonly onClip: (clip: Clip | null) => void;
  readonly openMenu: (entry: FileEntry | null) => void;
};

/** How long typeahead keeps adding letters to what it searches for. */
const TYPEAHEAD_MS = 700;

/** Commands that change files: a picker takes none of them from the keyboard. */
const changing: ReadonlySet<TreeCommand["type"]> = new Set(["copy", "cut", "paste", "rename", "delete"]);

const run = (command: TreeCommand, view: TreeKeysView): void => {
  const { state, rows, cursorEntry, actions, dispatch } = view;
  const { cursor } = state;
  switch (command.type) {
    case "cursor":
      dispatch({ type: "cursorMoved", move: moveCursor(rows, cursor, command.key) });
      return;
    case "open":
      if (cursorEntry !== null) actions.openEntry(cursorEntry, "key");
      return;
    case "rename":
      actions.startRename(cursorEntry);
      return;
    case "delete":
      actions.requestDelete(cursorEntry);
      return;
    case "copy":
    case "cut":
      actions.takeClip(cursorEntry, command.type);
      return;
    case "paste":
      actions.pasteInto(actions.targetDir(cursorEntry));
      return;
    case "escape":
      // The filter first, then the clip, then the notice.
      if (state.filter === "" && view.clip !== null) view.onClip(null);
      else dispatch({ type: "escaped" });
      return;
    case "menu":
      view.openMenu(cursorEntry);
      return;
    case "typeahead": {
      const typed = view.typed.current;
      const now = Date.now();
      const text = now - typed.at < TYPEAHEAD_MS ? typed.text + command.character : command.character;
      view.typed.current = { text, at: now };
      // A repeated single letter cycles rather than searching for "aa".
      const search = [...text].every((c) => c === text[0]) ? command.character : text;
      dispatch({ type: "cursorSet", path: typeahead(rows, cursor, search) });
      return;
    }
  }
};

/** A key on the tree's own element (not on a field inside it). */
export const treeKeyDown = (event: KeyboardEvent<HTMLDivElement>, view: TreeKeysView): void => {
  if (event.target !== event.currentTarget) return;
  const command = commandOf(event);
  if (command === undefined) return;
  // A picker changes no files from the keyboard; it only chooses a folder.
  if (view.directoriesOnly && changing.has(command.type)) return;
  // Escape with nothing to clear is not the tree's: a dialog around it closes on it.
  if (command.type === "escape" && !escapeIsTree(view.state, view.clip !== null)) return;
  event.preventDefault();
  event.stopPropagation();
  run(command, view);
};
