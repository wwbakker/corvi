/**
 * One root's view as data: where the tree starts and what is open, the cursor, the filter, the
 * inline name being typed, the open menu and dialog, the address bar, and whether an operation
 * runs. Every change is an action named for what happened, and `reduce` is pure, so each rule
 * below is a unit test rather than a timing in the page.
 *
 * A new root (or provider) is a new view: the shell remounts it, so nothing here resets on a
 * root change. The clip is the shell's (it outlives a visit to another root).
 */
import type { Effect } from "effect";
import { ancestorsOf, isWithin, parentOf } from "./paths.ts";
import type { EntryKind, FileBrowserError, FileEntry } from "./provider.ts";
import type { CursorMove } from "./treeModel.ts";

/** An inline name being typed: a new entry in a folder, or a new name for one. */
export type Naming =
  | {
      readonly kind: "new";
      readonly dir: string;
      readonly entryKind: EntryKind;
      readonly initial: string;
      readonly content?: Effect.Effect<string, FileBrowserError>;
    }
  | { readonly kind: "rename"; readonly entry: FileEntry };

export type Point = { readonly x: number; readonly y: number };

/** An open menu; `trigger` is the button that opened it, which closes it again. */
export type MenuState = { readonly at: Point; readonly trigger?: HTMLElement | null } & (
  | { readonly kind: "entry"; readonly entry: FileEntry | null }
  | { readonly kind: "roots" }
  | { readonly kind: "templates"; readonly dir: string }
);

export type Dialog =
  | { readonly kind: "delete"; readonly entry: FileEntry }
  | {
      readonly kind: "move";
      readonly entry: FileEntry;
      readonly target: string;
      readonly error: string | null;
    };

export type ViewState = {
  /** The folder the tree starts from; `""` is the root. */
  readonly top: string;
  readonly expanded: ReadonlySet<string>;
  readonly cursor: string | null;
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
};

export type Action =
  | { readonly type: "opened"; readonly dir: string }
  | { readonly type: "folded"; readonly dir: string }
  | { readonly type: "toggled"; readonly dir: string }
  | { readonly type: "collapsedAll" }
  | { readonly type: "cursorSet"; readonly path: string | null }
  | { readonly type: "cursorMoved"; readonly move: CursorMove }
  | { readonly type: "revealed"; readonly path: string }
  | { readonly type: "wentUp"; readonly dir: string }
  | { readonly type: "filterChanged"; readonly filter: string }
  | { readonly type: "escaped" }
  | { readonly type: "noticed"; readonly message: string | null }
  | { readonly type: "keysToggled" }
  | { readonly type: "namingStarted"; readonly naming: Naming }
  | { readonly type: "namingSubmitted" }
  | { readonly type: "namingRefused"; readonly message: string }
  | { readonly type: "namingEnded" }
  | { readonly type: "created"; readonly path: string }
  | { readonly type: "moved"; readonly from: string; readonly to: string }
  | { readonly type: "copied"; readonly into: string; readonly to: string }
  | { readonly type: "deleted"; readonly path: string; readonly next: string | null }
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

/** A view that starts on the host's open file: its folders open and the cursor on it. */
export const initialState = (selected: string | null): ViewState => ({
  top: "",
  expanded: new Set(selected === null ? [] : ancestorsOf(selected)),
  cursor: selected,
  filter: "",
  naming: null,
  namingError: null,
  menu: null,
  dialog: null,
  busy: false,
  notice: null,
  address: { editing: false, error: null, attempt: 0 },
  showKeys: false,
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

/** Whether Escape in the tree is the tree's: it clears the filter, the clip or the notice. With
 * none of them, it is a dialog's around the tree. */
export const escapeIsTree = (state: ViewState, clipHere: boolean): boolean =>
  state.filter !== "" || clipHere || state.notice !== null;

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
  return { ...state, top: inside ? state.top : "", expanded, cursor: path };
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
      return { ...state, expanded: new Set(), cursor: shown };
    }
    case "cursorSet":
      return { ...state, cursor: action.path };
    case "cursorMoved": {
      const { move } = action;
      let expanded = state.expanded;
      if (move.expand !== undefined) expanded = open(state, move.expand);
      if (move.collapse !== undefined) expanded = fold(expanded, move.collapse);
      return { ...state, expanded, cursor: move.cursor };
    }
    case "revealed":
      return reveal(state, action.path);
    case "wentUp":
      // The folder itself is what a new entry, a paste or a picker's choice applies to.
      return { ...state, top: action.dir, cursor: null };
    case "filterChanged":
      return { ...state, filter: action.filter };
    case "escaped":
      return state.filter !== "" ? { ...state, filter: "" } : { ...state, notice: null };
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
      return { ...state, naming: null, namingError: null, cursor: action.path };
    case "moved": {
      const { from, to } = action;
      const expanded = new Set(
        [...state.expanded].map((dir) => (isWithin(dir, from) ? `${to}${dir.slice(from.length)}` : dir)),
      );
      return reveal({ ...state, expanded }, to);
    }
    case "copied":
      return {
        ...state,
        expanded: action.into === state.top ? state.expanded : open(state, action.into),
        cursor: action.to,
      };
    case "deleted":
      return {
        ...state,
        cursor: action.next,
        expanded: new Set([...state.expanded].filter((dir) => !isWithin(dir, action.path))),
      };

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
        ? { ...state, address: done, top: answer.path, cursor: null }
        : { ...state, address: done, top: parentOf(answer.path), cursor: answer.path };
    }
    case "addressLeft":
      return { ...state, address: { editing: false, error: null, attempt: state.address.attempt + 1 } };
  }
};
