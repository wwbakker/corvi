/**
 * The tree's keys and clicks on a view: the command a key press is (`keymap.ts`), whether the
 * tree takes it, and what it does to the view; and what a click or a right-click on a row does to
 * the cursor and the selection.
 */
import type { KeyboardEvent, RefObject } from "react";
import {
  escapeClearsClip,
  escapeIsTree,
  rangeOf,
  reduce,
  targets,
  type Action,
  type Point,
  type ViewState,
} from "./browserState.ts";
import type { EntryActions } from "./entryActions.ts";
import { commandOf, type TreeCommand } from "./keymap.ts";
import type { Clip } from "./operations.ts";
import type { FileEntry } from "./provider.ts";
import { moveCursor, typeahead, type Row } from "./treeModel.ts";

export type TreeKeysView = {
  readonly state: ViewState;
  readonly rows: readonly Row[];
  readonly cursorEntry: FileEntry | null;
  /** What the keys act on: the selection, or the cursor's entry (`targets`). */
  readonly targets: readonly FileEntry[];
  readonly clip: Clip | null;
  readonly directoriesOnly: boolean;
  /** What typeahead has gathered, and when its last letter came. */
  readonly typed: RefObject<{ readonly text: string; readonly at: number }>;
  readonly actions: EntryActions;
  readonly dispatch: (action: Action) => void;
  readonly onClip: (clip: Clip | null) => void;
  readonly openMenu: (entries: readonly FileEntry[], at?: Point) => void;
  readonly focusTree: () => void;
};

/** How long typeahead keeps adding letters to what it searches for. */
const TYPEAHEAD_MS = 700;

/** Commands that change files: a picker takes none of them from the keyboard. */
const changing: ReadonlySet<TreeCommand["type"]> = new Set([
  "copy",
  "cut",
  "paste",
  "rename",
  "delete",
  "selectAll",
]);

const drawnPaths = (rows: readonly Row[]): readonly string[] =>
  rows.flatMap((row) => (row.type === "entry" ? [row.entry.path] : []));

const run = (command: TreeCommand, view: TreeKeysView): void => {
  const { state, rows, cursorEntry, targets, actions, dispatch } = view;
  const { cursor } = state;
  switch (command.type) {
    case "cursor": {
      const move = moveCursor(rows, cursor, command.key);
      // A picker chooses one folder: Shift moves as a plain key does.
      const range =
        command.extend && !view.directoriesOnly
          ? rangeOf(drawnPaths(rows), state.anchor ?? cursor, move.cursor)
          : undefined;
      dispatch(range === undefined ? { type: "cursorMoved", move } : { type: "cursorMoved", move, range });
      return;
    }
    case "selectAll":
      dispatch({ type: "selectedAll", paths: drawnPaths(rows) });
      return;
    case "open":
      if (cursorEntry !== null) actions.openEntry(cursorEntry, "key");
      return;
    case "rename":
      // Rename takes one row: with several selected, F2 does nothing.
      actions.startRename(targets.length === 1 ? (targets[0] ?? null) : null);
      return;
    case "delete":
      actions.requestDelete(targets);
      return;
    case "copy":
    case "cut":
      actions.takeClip(targets, command.type);
      return;
    case "paste":
      actions.pasteInto(actions.targetDir(cursorEntry));
      return;
    case "escape":
      // The filter first, then the selection, then the clip, then the notice.
      if (escapeClearsClip(state) && view.clip !== null) view.onClip(null);
      else dispatch({ type: "escaped" });
      return;
    case "menu":
      view.openMenu(targets);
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

/** A click on a row: Shift selects the drawn rows from the anchor, Ctrl/Cmd toggles the row, and
 * a plain click selects it alone and opens it (a file) or folds it (a folder). A picker chooses
 * one folder: every click is a plain one there. */
export const treeClick = (entry: FileEntry, how: "plain" | "toggle" | "range", view: TreeKeysView): void => {
  view.focusTree();
  if (how === "plain" || view.directoriesOnly) {
    view.dispatch({ type: "clicked", path: entry.path, how: "plain" });
    view.actions.openEntry(entry, "click");
  } else if (how === "toggle") view.dispatch({ type: "clicked", path: entry.path, how });
  else {
    const range = rangeOf(drawnPaths(view.rows), view.state.anchor ?? view.state.cursor, entry.path);
    view.dispatch({ type: "clicked", path: entry.path, how, range });
  }
};

/** A right-click on a row: on a selected one the selection stays and the menu acts on it all; on
 * another, the row is selected alone. */
export const treeMenuClick = (entry: FileEntry, at: Point, view: TreeKeysView): void => {
  const focused: Action = { type: "cursorFocused", path: entry.path };
  view.dispatch(focused);
  const drawn = view.rows.flatMap((row) => (row.type === "entry" ? [row.entry] : []));
  view.openMenu(targets(reduce(view.state, focused), drawn), at);
};
