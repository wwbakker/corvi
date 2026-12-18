/**
 * One root's view as data: where the tree starts and what is open, the cursor, the filter, the
 * inline name being typed, the open menu and dialog, the address bar, and whether an operation
 * runs, and the selection. Every change is an action named for what happened, and `reduce` is
 * pure, so each rule below is a unit test rather than a timing in the page.
 *
 * The selection is a set of paths with an anchor that Shift extends from. A plain move or click
 * selects only the cursor's row. What an action applies to is `targets`: the selected rows that
 * are drawn, when the cursor is one of them, or else the cursor's row alone.
 *
 * A new root (or provider) is a new view: the shell remounts it, so nothing here resets on a
 * root change. The clip is the shell's (it outlives a visit to another root).
 */
import { ancestorsOf, isWithin, parentOf } from "./paths.ts";
import type { EntryKind, FileEntry } from "./provider.ts";
import type { CursorMove } from "./treeModel.ts";
import type { FileTemplate } from "./types.ts";

/** An inline name being typed: a new entry in a folder, or a new name for one. */
export type Naming =
  | {
      readonly kind: "new";
      readonly dir: string;
      readonly entryKind: EntryKind;
      readonly initial: string;
      /** What it is made from, when a template starts it. */
      readonly template?: FileTemplate;
    }
  | { readonly kind: "rename"; readonly entry: FileEntry };

export type Point = { readonly x: number; readonly y: number };

/** An open menu; `trigger` is the button that opened it, which closes it again. */
export type MenuState = { readonly at: Point; readonly trigger?: HTMLElement | null } &
  /** The entries the menu acts on; none for the folder the tree starts from. */
  (
    | { readonly kind: "entry"; readonly entries: readonly FileEntry[] }
    | { readonly kind: "roots" }
    | { readonly kind: "templates"; readonly dir: string }
  );

export type Dialog =
  | { readonly kind: "delete"; readonly entries: readonly FileEntry[] }
  | {
      readonly kind: "move";
      readonly entries: readonly FileEntry[];
      readonly target: string;
      readonly error: string | null;
    };

export type ViewState = {
  /** The folder the tree starts from; `""` is the root. */
  readonly top: string;
  readonly expanded: ReadonlySet<string>;
  readonly cursor: string | null;
  /** The selected rows' paths; the cursor's row alone unless Shift or Ctrl/Cmd added more. */
  readonly selection: ReadonlySet<string>;
  /** Where Shift extends the selection from. */
  readonly anchor: string | null;
  readonly filter: string;
  readonly naming: Naming | null;
  readonly namingError: string | null;
  readonly menu: MenuState | null;
  readonly dialog: Dialog | null;
  /** A delete or a move runs: its dialog waits for it. */
  readonly busy: boolean;
  readonly notice: string | null;
  readonly address: {
    readonly editing: boolean;
    readonly error: string | null;
    /** The latest try's number: an answer to an older one, or after leaving the field, is dropped. */
    readonly attempt: number;
  };
  readonly showKeys: boolean;
  /** The folder a drag over the tree would drop into, drawn highlighted; null with no drag. */
  readonly dropTarget: string | null;
};

export type Action =
  | { readonly type: "opened"; readonly dir: string }
  | { readonly type: "folded"; readonly dir: string }
  | { readonly type: "toggled"; readonly dir: string }
  | { readonly type: "collapsedAll" }
  | { readonly type: "cursorSet"; readonly path: string | null }
  /** With `range`, Shift was held: the drawn rows from the anchor to the new cursor. */
  | { readonly type: "cursorMoved"; readonly move: CursorMove; readonly range?: readonly string[] }
  /** A row clicked: alone, toggled in the selection (Ctrl/Cmd), or a range from the anchor (Shift). */
  | {
      readonly type: "clicked";
      readonly path: string;
      readonly how: "plain" | "toggle" | "range";
      readonly range?: readonly string[];
    }
  | { readonly type: "selectedAll"; readonly paths: readonly string[] }
  /** The cursor moves to a row and the selection stays: a right-click on a selected row. */
  | { readonly type: "cursorFocused"; readonly path: string }
  | { readonly type: "revealed"; readonly path: string }
  | { readonly type: "wentUp"; readonly dir: string }
  | { readonly type: "filterChanged"; readonly filter: string }
  | { readonly type: "escaped" }
  | { readonly type: "noticed"; readonly message: string | null }
  | { readonly type: "keysToggled" }
  | { readonly type: "dropTargetChanged"; readonly dir: string | null }
  | { readonly type: "namingStarted"; readonly naming: Naming }
  | { readonly type: "namingSubmitted" }
  | { readonly type: "namingRefused"; readonly message: string }
  | { readonly type: "namingEnded" }
  | { readonly type: "created"; readonly path: string }
  | { readonly type: "moved"; readonly moves: readonly { readonly from: string; readonly to: string }[] }
  | { readonly type: "copied"; readonly into: string; readonly made: readonly string[] }
  | { readonly type: "deleted"; readonly paths: readonly string[]; readonly next: string | null }
  | { readonly type: "menuToggled"; readonly menu: MenuState }
  | { readonly type: "menuClosed" }
  | { readonly type: "dialogOpened"; readonly dialog: Dialog }
  | { readonly type: "dialogClosed" }
  | { readonly type: "moveTargetChanged"; readonly dir: string }
  | { readonly type: "moveFailed"; readonly message: string }
  | { readonly type: "operationStarted" }
  | { readonly type: "operationEnded" }
  | { readonly type: "addressOpened" }
  | { readonly type: "addressTried"; readonly attempt: number; readonly error?: string }
  | {
      readonly type: "addressAnswered";
      readonly attempt: number;
      readonly answer:
        { readonly kind: "directory" | "file"; readonly path: string } | { readonly error: string };
    }
  | { readonly type: "addressLeft" };

const only = (path: string | null): ReadonlySet<string> => new Set(path === null ? [] : [path]);

/** The cursor on a path, selected alone and the anchor for Shift. */
const pointAt = (state: ViewState, path: string | null): ViewState => ({
  ...state,
  cursor: path,
  selection: only(path),
  anchor: path,
});

/** The anchor after a range: the one it ran from, or — when that was not drawn, so the range is
 * the row alone — the row, so the next Shift extends from there. */
const anchorOf = (state: ViewState, range: readonly string[], to: string | null): string | null => {
  const from = state.anchor ?? state.cursor;
  return from !== null && range.includes(from) ? from : to;
};

/** The drawn paths from `from` to `to`, either way round: what Shift selects. Without an anchor
 * drawn, the range is `to` alone. */
export const rangeOf = (
  drawn: readonly string[],
  from: string | null,
  to: string | null,
): readonly string[] => {
  if (to === null) return [];
  const start = from === null ? -1 : drawn.indexOf(from);
  const end = drawn.indexOf(to);
  if (start < 0 || end < 0) return [to];
  return drawn.slice(Math.min(start, end), Math.max(start, end) + 1);
};

/** What an action applies to, given the entries drawn now in row order: the selected ones, when
 * the cursor is one of them and there are several, or else the cursor's entry. An entry inside a
 * selected folder is left out: the folder takes it along. Nothing hidden is ever a target. */
export const targets = (state: ViewState, drawn: readonly FileEntry[]): readonly FileEntry[] => {
  const atCursor = drawn.find((entry) => entry.path === state.cursor);
  if (atCursor === undefined) return [];
  if (state.selection.size < 2 || !state.selection.has(atCursor.path)) return [atCursor];
  const picked = drawn.filter((entry) => state.selection.has(entry.path));
  return picked.filter(
    (entry) =>
      !picked.some(
        (other) =>
          other.kind === "directory" && other.path !== entry.path && isWithin(entry.path, other.path),
      ),
  );
};

/** A view that starts on the host's open file — its folders open and the cursor on it — with the
 * tree starting from `start` (the root by default) and the folders the host remembered open. */
export const initialState = (
  selected: string | null,
  start = "",
  expanded: ReadonlySet<string> = new Set(),
): ViewState => ({
  top: start,
  expanded: new Set([...expanded, ...(selected === null ? [] : ancestorsOf(selected))]),
  cursor: selected,
  selection: only(selected),
  anchor: selected,
  filter: "",
  naming: null,
  namingError: null,
  menu: null,
  dialog: null,
  busy: false,
  notice: null,
  address: { editing: false, error: null, attempt: 0 },
  showKeys: false,
  dropTarget: null,
});

/** The directories whose listings the tree needs: the top, and each open folder all of whose
 * parents below the top are open too. */
export const wantedDirs = (top: string, expanded: ReadonlySet<string>): readonly string[] => [
  top,
  ...[...expanded]
    .filter((dir) => dir !== top && isWithin(dir, top))
    .filter((dir) =>
      ancestorsOf(dir).every(
        (ancestor) => !isWithin(ancestor, top) || ancestor === top || expanded.has(ancestor),
      ),
    )
    .sort(),
];

/** Whether Escape in the tree is the tree's: it clears the filter, the selection, the clip or the
 * notice, in that order. With none of them, it is a dialog's around the tree. */
export const escapeIsTree = (state: ViewState, clipHere: boolean): boolean =>
  state.filter !== "" || state.selection.size > 1 || clipHere || state.notice !== null;

/** Whether Escape now clears the clip: the filter and a selection of several go first. */
export const escapeClearsClip = (state: ViewState): boolean =>
  state.filter === "" && state.selection.size < 2;

/** Open a folder, and the folders above it below the top: a folder the filter shows inside a
 * folded parent is then listed, and stays in view without the filter. */
const open = (state: ViewState, dir: string): ReadonlySet<string> => {
  const next = new Set(state.expanded);
  next.add(dir);
  for (const above of ancestorsOf(dir))
    if (above !== state.top && isWithin(above, state.top)) next.add(above);
  return next;
};

const fold = (expanded: ReadonlySet<string>, dir: string): ReadonlySet<string> => {
  const next = new Set(expanded);
  next.delete(dir);
  return next;
};

/** The cursor on a path, with the folders above it open; a path the tree does not show from its
 * top (outside it, or the top itself) takes the top back to the root. */
const reveal = (state: ViewState, path: string): ViewState => {
  const inside = path !== state.top && isWithin(path, state.top);
  const from = inside ? state.top : "";
  const expanded = new Set(state.expanded);
  for (const dir of ancestorsOf(path)) if (isWithin(dir, from) && dir !== from) expanded.add(dir);
  return pointAt({ ...state, top: inside ? state.top : "", expanded }, path);
};

export const reduce = (state: ViewState, action: Action): ViewState => {
  switch (action.type) {
    case "opened":
      return { ...state, expanded: open(state, action.dir) };
    case "folded":
      return { ...state, expanded: fold(state.expanded, action.dir) };
    case "toggled":
      return state.expanded.has(action.dir)
        ? { ...state, expanded: fold(state.expanded, action.dir) }
        : { ...state, expanded: open(state, action.dir) };
    case "collapsedAll": {
      const { cursor, top } = state;
      // The cursor goes to its folder just below the top, the row it would be hidden under.
      const shown =
        cursor === null
          ? null
          : (ancestorsOf(cursor).find((dir) => isWithin(dir, top) && dir !== top) ?? cursor);
      return pointAt({ ...state, expanded: new Set() }, shown);
    }
    case "cursorSet":
      return pointAt(state, action.path);
    case "cursorMoved": {
      const { move, range } = action;
      let expanded = state.expanded;
      if (move.expand !== undefined) expanded = open(state, move.expand);
      if (move.collapse !== undefined) expanded = fold(expanded, move.collapse);
      if (range === undefined) return pointAt({ ...state, expanded }, move.cursor);
      return {
        ...state,
        expanded,
        cursor: move.cursor,
        selection: new Set(range),
        anchor: anchorOf(state, range, move.cursor),
      };
    }
    case "clicked": {
      const { path } = action;
      if (action.how === "plain") return pointAt(state, path);
      if (action.how === "range")
        return {
          ...state,
          cursor: path,
          selection: new Set(action.range ?? [path]),
          anchor: anchorOf(state, action.range ?? [path], path),
        };
      // A toggle starts from what is selected: the cursor's row, when the selection is empty.
      const selection = new Set(
        state.selection.size === 0 && state.cursor !== null ? [state.cursor] : state.selection,
      );
      if (selection.has(path) && selection.size > 1) {
        selection.delete(path);
        // The cursor stays among the selected rows: what is acted on is what is drawn selected.
        const kept =
          state.cursor !== null && selection.has(state.cursor) ? state.cursor : [...selection].at(-1);
        return { ...state, cursor: kept ?? null, selection, anchor: kept ?? null };
      }
      selection.add(path);
      return { ...state, cursor: path, selection, anchor: path };
    }
    case "cursorFocused":
      return state.selection.has(action.path)
        ? { ...state, cursor: action.path }
        : pointAt(state, action.path);
    case "selectedAll":
      return action.paths.length === 0
        ? state
        : ((cursor) => ({ ...state, selection: new Set(action.paths), cursor, anchor: cursor }))(
            state.cursor !== null && action.paths.includes(state.cursor)
              ? state.cursor
              : (action.paths[0] ?? null),
          );
    case "dropTargetChanged":
      return state.dropTarget === action.dir ? state : { ...state, dropTarget: action.dir };
    case "revealed":
      return reveal(state, action.path);
    case "wentUp":
      // The folder itself is what a new entry, a paste or a picker's choice applies to.
      return pointAt({ ...state, top: action.dir }, null);
    case "filterChanged":
      return { ...state, filter: action.filter };
    case "escaped":
      if (state.filter !== "") return { ...state, filter: "" };
      if (state.selection.size > 1) return pointAt(state, state.cursor);
      return { ...state, notice: null };
    case "noticed":
      return { ...state, notice: action.message };
    case "keysToggled":
      return { ...state, showKeys: !state.showKeys };

    case "namingStarted": {
      const { naming } = action;
      const expanded =
        naming.kind === "new" && naming.dir !== state.top ? open(state, naming.dir) : state.expanded;
      return { ...state, expanded, naming, namingError: null };
    }
    case "namingSubmitted":
      // The refusal of the last try no longer stands while this one is on its way.
      return { ...state, namingError: null };
    case "namingRefused":
      return state.naming === null ? state : { ...state, namingError: action.message };
    case "namingEnded":
      return { ...state, naming: null, namingError: null };

    case "created":
      return pointAt({ ...state, naming: null, namingError: null }, action.path);
    case "moved": {
      const { moves } = action;
      if (moves.length === 0) return state;
      const follow = (dir: string): string => {
        const move = moves.find(({ from }) => isWithin(dir, from));
        return move === undefined ? dir : `${move.to}${dir.slice(move.from.length)}`;
      };
      // Each moved entry is shown where it went: its folders open, the cursor on the first.
      let next: ViewState = { ...state, expanded: new Set([...state.expanded].map(follow)) };
      for (const { to } of [...moves].reverse()) next = reveal(next, to);
      return moves.length === 1 ? next : { ...next, selection: new Set(moves.map(({ to }) => to)) };
    }
    case "copied": {
      const first = action.made[0];
      if (first === undefined) return state;
      const opened = {
        ...state,
        expanded: action.into === state.top ? state.expanded : open(state, action.into),
      };
      return { ...pointAt(opened, first), selection: new Set(action.made) };
    }
    case "deleted":
      return pointAt(
        {
          ...state,
          expanded: new Set(
            [...state.expanded].filter((dir) => !action.paths.some((path) => isWithin(dir, path))),
          ),
        },
        action.next,
      );

    case "menuToggled": {
      const { menu } = state;
      const same = menu !== null && menu.trigger != null && menu.trigger === action.menu.trigger;
      return { ...state, menu: same ? null : action.menu };
    }
    case "menuClosed":
      return { ...state, menu: null };

    case "dialogOpened":
      return { ...state, dialog: action.dialog };
    case "dialogClosed":
      // A dialog whose operation runs waits for its answer.
      return state.busy ? state : { ...state, dialog: null };
    case "moveTargetChanged":
      return state.dialog?.kind === "move"
        ? { ...state, dialog: { ...state.dialog, target: action.dir } }
        : state;
    case "moveFailed":
      return state.dialog?.kind === "move"
        ? { ...state, dialog: { ...state.dialog, error: action.message } }
        : state;
    case "operationStarted":
      return { ...state, busy: true };
    case "operationEnded":
      return { ...state, busy: false };

    case "addressOpened":
      return { ...state, address: { ...state.address, editing: true, error: null } };
    case "addressTried":
      return {
        ...state,
        address: { editing: true, error: action.error ?? null, attempt: action.attempt },
      };
    case "addressAnswered": {
      const { address } = state;
      if (!address.editing || address.attempt !== action.attempt) return state;
      const { answer } = action;
      if ("error" in answer) return { ...state, address: { ...address, error: answer.error } };
      const done = { ...address, editing: false, error: null };
      return answer.kind === "directory"
        ? pointAt({ ...state, address: done, top: answer.path }, null)
        : pointAt({ ...state, address: done, top: parentOf(answer.path) }, answer.path);
    }
    case "addressLeft":
      return { ...state, address: { editing: false, error: null, attempt: state.address.attempt + 1 } };
  }
};
