/**
 * What a view does to its entries: new, rename, clip and paste, delete, move, open, copy the path,
 * and the context menu that offers them. Delete, move, clip and paste take every target (the
 * selection); several run in turn and stop at the first failure, and what was done stays done. Each answer goes back to the view as an action; the view
 * hands in what it is now (its state, its rows, the clip) and what it reaches (the provider, the
 * operations runner, the host).
 */
import type { RefObject } from "react";
import { Effect } from "effect";
import type { Action, ViewState } from "./browserState.ts";
import { entryMenu } from "./entryMenu.ts";
import type { MenuItem } from "./Menu.tsx";
import {
  createEntry,
  createFolderWith,
  inTurn,
  moveInto,
  pasteOne,
  renameEntry,
  type Clip,
  type ClipEntry,
  type InTurn,
} from "./operations.ts";
import { isWithin, nameOf, parentOf } from "./paths.ts";
import {
  errorMessage,
  type EntryKind,
  type FileBrowserError,
  type FileEntry,
  type FileRoot,
} from "./provider.ts";
import type { Row } from "./treeModel.ts";
import type { FileBrowserProps, FileTemplate } from "./types.ts";
import type { Run } from "./useOperations.ts";

export type EntryActionsView = {
  readonly root: FileRoot;
  readonly state: ViewState;
  readonly rows: readonly Row[];
  readonly clip: Clip | null;
  readonly directoriesOnly: boolean;
  readonly dispatch: (action: Action) => void;
  readonly run: Run;
  readonly forget: (path: string) => void;
  readonly focusTree: () => void;
  /** The host's props now: an answer that comes late tells the host rendered then. */
  readonly host: RefObject<Pick<FileBrowserProps, "onChanged" | "onOpen" | "onPick">>;
  readonly decorate: FileBrowserProps["decorate"];
  readonly templates: FileBrowserProps["templates"];
  readonly menuItems: FileBrowserProps["menuItems"];
  readonly confirmDelete: FileBrowserProps["confirmDelete"];
  readonly checkPath: FileBrowserProps["checkPath"];
  readonly onClip: (clip: Clip | null) => void;
  readonly onClipGone: (path: string) => void;
};

export type EntryActions = {
  /** The folder a new entry or a paste goes into: the entry's folder, or the entry's own. */
  readonly targetDir: (entry: FileEntry | null) => string;
  readonly disabledEntry: (entry: FileEntry | null) => boolean;
  /** Whether nothing may be put into `dir`: the root is read-only, or the folder (or one around
   * it) is decorated `readOnly`. */
  readonly closedDir: (dir: string) => boolean;
  /** Every entry may be renamed, moved, cut and deleted; none is no target. */
  readonly canChange: (entries: readonly FileEntry[]) => boolean;
  readonly startNew: (dir: string, entryKind: EntryKind, template?: FileTemplate) => void;
  readonly startRename: (entry: FileEntry | null) => void;
  readonly finishNaming: () => void;
  readonly submitName: (name: string) => void;
  readonly takeClip: (entries: readonly FileEntry[], mode: Clip["mode"]) => void;
  readonly pasteInto: (dir: string) => void;
  readonly requestDelete: (entries: readonly FileEntry[]) => void;
  readonly deleteNow: (entries: readonly FileEntry[]) => void;
  readonly startMove: (entries: readonly FileEntry[]) => void;
  /** Whether `entries` may be dropped into `dir`: not into a folder being dragged, or below it. */
  readonly canDropInto: (entries: readonly FileEntry[], dir: string) => boolean;
  /** A drop: the entries moved (or copied, with `copy`) into `dir`, at once. */
  readonly dropInto: (entries: readonly FileEntry[], dir: string, copy: boolean) => void;
  readonly moveNow: (entries: readonly FileEntry[], dir: string) => void;
  readonly openEntry: (entry: FileEntry, how: "key" | "click") => void;
  readonly entryItems: (entries: readonly FileEntry[]) => readonly MenuItem[];
};

/** What a run of several says when one failed: how many of those before it changed something
 * (`done`), and why it failed. One alone says only the provider's words, as a single operation
 * always has. */
const partly = <I, B>(
  verb: string,
  total: number,
  done: number,
  result: InTurn<I, B>,
  pathOf: (item: I) => string,
): string | null => {
  const { failed } = result;
  if (failed === undefined) return null;
  const why = errorMessage(failed.error);
  if (total === 1) return why;
  return `${verb} ${done} of ${total}. ${nameOf(pathOf(failed.item))} failed: ${why}`;
};

export const entryActions = (view: EntryActionsView): EntryActions => {
  const { state, rows, clip, directoriesOnly, dispatch, run, forget, focusTree, decorate } = view;
  const { top, naming } = state;
  const provider = view.root.provider;
  const readOnly = view.root.readOnly === true;
  const host = (): EntryActionsView["host"]["current"] => view.host.current;

  const targetDir = (entry: FileEntry | null): string =>
    entry === null ? top : entry.kind === "directory" ? entry.path : parentOf(entry.path);
  const disabledEntry = (entry: FileEntry | null): boolean =>
    entry !== null && decorate?.(entry)?.disabled === true;
  const closedDir = (dir: string): boolean => {
    if (readOnly) return true;
    if (dir === "") return false;
    const parts = dir.split("/");
    return parts.some((_, index) => {
      const path = parts.slice(0, index + 1).join("/");
      return decorate?.({ name: parts[index] ?? path, path, kind: "directory" })?.readOnly === true;
    });
  };
  /** Not to be renamed, moved, cut or deleted: the host disabled it, made it read-only or fixed it,
   * or it is in a folder the host made read-only — by any way in, the menu, a key or a drag. */
  const lockedEntry = (entry: FileEntry): boolean => {
    const decoration = decorate?.(entry);
    return (
      decoration?.disabled === true ||
      decoration?.readOnly === true ||
      decoration?.fixed === true ||
      closedDir(parentOf(entry.path))
    );
  };
  const canChange = (entries: readonly FileEntry[]): boolean =>
    !readOnly && entries.length > 0 && entries.every((entry) => !lockedEntry(entry));
  /** A folder the host fixed is one of its places, not something to have twice. */
  const canCopy = (entries: readonly FileEntry[]): boolean =>
    entries.every((entry) => decorate?.(entry)?.fixed !== true);
  const canPasteInto = (dir: string): boolean => clip !== null && !closedDir(dir);

  const startNew = (dir: string, entryKind: EntryKind, template?: FileTemplate): void => {
    if (closedDir(dir)) return;
    dispatch({
      type: "namingStarted",
      naming: {
        kind: "new",
        dir,
        entryKind,
        initial: template?.name ?? "",
        ...(template === undefined ? {} : { template }),
      },
    });
  };
  const startRename = (entry: FileEntry | null): void => {
    if (entry === null || !canChange([entry])) return;
    dispatch({ type: "namingStarted", naming: { kind: "rename", entry } });
  };
  const finishNaming = (): void => {
    dispatch({ type: "namingEnded" });
    focusTree();
  };

  /** After moves: the cursor, the selection and the open folders follow the entries to their new
   * places, what was listed under the old ones is forgotten, and a clip of them is gone. */
  const followMoves = (moves: readonly { readonly from: string; readonly to: string }[]): void => {
    const real = moves.filter(({ from, to }) => from !== to);
    if (real.length === 0) return;
    for (const { from } of real) forget(from);
    dispatch({ type: "moved", moves: real });
    for (const { from, to } of real) {
      view.onClipGone(from);
      host().onChanged?.({ type: "moved", from, to });
    }
  };

  const submitName = (name: string): void => {
    if (naming === null) return;
    dispatch({ type: "namingSubmitted" });
    const refused = (message: string): void => dispatch({ type: "namingRefused", message });
    if (naming.kind === "new") {
      const { dir, entryKind } = naming;
      const template = naming.template;
      const folderFile = template?.inFolder;
      type Made = { readonly path: string; readonly kind: EntryKind; readonly file?: string };
      const made: Effect.Effect<Made, FileBrowserError> =
        template !== undefined && folderFile !== undefined
          ? Effect.map(
              createFolderWith(provider, dir, name, { ...template, inFolder: folderFile }, view.checkPath),
              (created): Made => ({ path: created.folder, kind: "directory", file: created.file }),
            )
          : Effect.map(
              createEntry(provider, dir, name, entryKind, template?.content, view.checkPath),
              (path): Made => ({ path, kind: entryKind, ...(entryKind === "file" ? { file: path } : {}) }),
            );
      run(made, {
        onSuccess: ({ path, kind, file }) => {
          dispatch({ type: "created", path });
          focusTree();
          host().onChanged?.({ type: "created", path, kind });
          if (file !== undefined && !directoriesOnly)
            host().onOpen?.({ name: nameOf(file), path: file, kind: "file" });
        },
        onFailure: refused,
      });
    } else {
      const from = naming.entry.path;
      run(renameEntry(provider, from, name, view.checkPath), {
        onSuccess: (to) => {
          finishNaming();
          followMoves([{ from, to }]);
        },
        onFailure: refused,
      });
    }
  };

  const takeClip = (entries: readonly FileEntry[], mode: Clip["mode"]): void => {
    if (entries.length === 0) return;
    if (mode === "cut" ? !canChange(entries) : !canCopy(entries)) return;
    view.onClip({ mode, entries: entries.map(({ path, kind }) => ({ path, kind })) });
    dispatch({ type: "noticed", message: null });
  };
  /** Put entries into `dir`, moving (`cut`) or copying them in turn. What changed is followed:
   * moved entries stay selected where they went, copies are selected. `onDone` hears which entries
   * were put, so a clip can keep what was not. */
  const putInto = (
    verb: string,
    mode: Clip["mode"],
    entries: readonly ClipEntry[],
    dir: string,
    onDone?: (put: readonly ClipEntry[]) => void,
  ): void => {
    if (closedDir(dir)) return;
    run(
      inTurn(entries, (entry) => pasteOne(provider, { mode, ...entry }, dir, view.checkPath)),
      {
        onSuccess: (result) => {
          const moves = result.done.map(({ item, value }) => ({ from: item.path, to: value }));
          // A cut put where it already is changes nothing, and does not count.
          const changed = mode === "cut" ? moves.filter(({ from, to }) => from !== to) : moves;
          onDone?.(result.done.map(({ item }) => item));
          if (mode === "cut") followMoves(changed);
          else {
            dispatch({ type: "copied", into: dir, made: moves.map(({ to }) => to) });
            for (const { from, to } of moves) host().onChanged?.({ type: "copied", from, to });
          }
          const message = partly(verb, entries.length, changed.length, result, (entry) => entry.path);
          if (message !== null) dispatch({ type: "noticed", message });
        },
      },
    );
  };

  const canDropInto = (entries: readonly FileEntry[], dir: string): boolean =>
    canChange(entries) &&
    !closedDir(dir) &&
    !entries.some((entry) => entry.kind === "directory" && isWithin(dir, entry.path));
  const dropInto = (entries: readonly FileEntry[], dir: string, copy: boolean): void => {
    if (!canDropInto(entries, dir)) return;
    putInto(copy ? "Copied" : "Moved", copy ? "copy" : "cut", entries, dir);
    focusTree();
  };

  const pasteInto = (dir: string): void => {
    if (clip === null || !canPasteInto(dir)) return;
    const held = clip;
    putInto("Pasted", held.mode, held.entries, dir, (put) => {
      if (held.mode !== "cut") return;
      // What moved leaves the clip; what did not stays on it, to paste again.
      const left = held.entries.filter((entry) => !put.includes(entry));
      view.onClip(left.length === 0 ? null : { mode: "cut", entries: left });
    });
  };

  /** Where the cursor goes after a delete: the row after the last deleted one's subtree, or the
   * row before the first, or nowhere. */
  const afterDelete = (entries: readonly FileEntry[]): string | null => {
    const drawn = rows.flatMap((row) => (row.type === "entry" ? [row.entry.path] : []));
    const gone = (path: string): boolean => entries.some((entry) => isWithin(path, entry.path));
    const indexes = entries.map((entry) => drawn.indexOf(entry.path)).filter((index) => index >= 0);
    if (indexes.length === 0) return null;
    const after = drawn.slice(Math.max(...indexes) + 1).find((path) => !gone(path));
    // Before the last one, so a row left between two deleted ones is found too.
    const before = drawn
      .slice(0, Math.max(...indexes))
      .reverse()
      .find((path) => !gone(path));
    return after ?? before ?? null;
  };

  const deleteNow = (entries: readonly FileEntry[]): void => {
    const next = afterDelete(entries);
    run(
      inTurn(entries, (entry) => provider.delete(entry.path)),
      {
        holds: true,
        onSuccess: (result) => {
          dispatch({ type: "dialogClosed" });
          const paths = result.done.map(({ item }) => item.path);
          for (const path of paths) forget(path);
          // A delete that stopped part way keeps the cursor on the entry it stopped at.
          dispatch({ type: "deleted", paths, next: result.failed?.item.path ?? next });
          for (const path of paths) {
            view.onClipGone(path);
            host().onChanged?.({ type: "deleted", path });
          }
          const message = partly(
            "Deleted",
            entries.length,
            result.done.length,
            result,
            (entry) => entry.path,
          );
          if (message !== null) dispatch({ type: "noticed", message });
          focusTree();
        },
        // A provider that died: the dialog goes, and the notice says so.
        onFailure: (message) => {
          dispatch({ type: "dialogClosed" });
          dispatch({ type: "noticed", message });
        },
      },
    );
  };
  const requestDelete = (entries: readonly FileEntry[]): void => {
    if (!canChange(entries)) return;
    const ask = view.confirmDelete;
    if (ask === undefined) dispatch({ type: "dialogOpened", dialog: { kind: "delete", entries } });
    // The question changes nothing: no reload for it.
    else run(ask(entries), { changes: false, onSuccess: (yes) => yes && deleteNow(entries) });
  };

  const startMove = (entries: readonly FileEntry[]): void => {
    const first = entries[0];
    if (first === undefined || !canChange(entries)) return;
    dispatch({
      type: "dialogOpened",
      dialog: { kind: "move", entries, target: parentOf(first.path), error: null },
    });
  };
  const moveNow = (entries: readonly FileEntry[], dir: string): void => {
    if (closedDir(dir)) {
      dispatch({ type: "moveFailed", message: `${dir} is read-only: nothing is moved into it.` });
      return;
    }
    // A folder being moved, or one inside it, is no place to move to: nothing is moved at all.
    const into = entries.find((entry) => entry.kind === "directory" && isWithin(dir, entry.path));
    if (into !== undefined) {
      dispatch({ type: "moveFailed", message: `${into.path} cannot be moved inside itself.` });
      return;
    }
    run(
      inTurn(entries, (entry) => moveInto(provider, entry.path, dir, view.checkPath)),
      {
        holds: true,
        onSuccess: (result) => {
          const moves = result.done.map(({ item, value }) => ({ from: item.path, to: value }));
          // An entry already in the folder is not moved, and does not count.
          const moved = moves.filter(({ from, to }) => from !== to);
          const message = partly("Moved", entries.length, moved.length, result, (entry) => entry.path);
          // Nothing moved: the dialog stays, with the reason, for another folder.
          if (message !== null && moved.length === 0) {
            dispatch({ type: "moveFailed", message });
            return;
          }
          dispatch({ type: "dialogClosed" });
          followMoves(moved);
          if (message !== null) dispatch({ type: "noticed", message });
          focusTree();
        },
        onFailure: (message) => dispatch({ type: "moveFailed", message }),
      },
    );
  };

  /** Enter on a row: a file opens, a folder folds or unfolds (and opens, when the host says it is
   * one thing) — or, in a picker, is the pick. A click is the same but never picks: a picker's click
   * only points at the folder. */
  const openEntry = (entry: FileEntry, how: "key" | "click"): void => {
    if (entry.kind === "directory") {
      if (directoriesOnly && how === "key") {
        if (disabledEntry(entry)) return;
        if (host().onPick?.(entry.path) === false) dispatch({ type: "toggled", dir: entry.path });
      } else {
        dispatch({ type: "toggled", dir: entry.path });
        if (!directoriesOnly && decorate?.(entry)?.opens === true && !disabledEntry(entry))
          host().onOpen?.(entry);
      }
      return;
    }
    if (!disabledEntry(entry)) host().onOpen?.(entry);
  };

  const copyPath = (entries: readonly FileEntry[]): void => {
    void navigator.clipboard
      ?.writeText(entries.map((entry) => entry.path).join("\n"))
      .catch(() => dispatch({ type: "noticed", message: "The path could not be copied." }));
  };

  const entryItems = (entries: readonly FileEntry[]): readonly MenuItem[] => {
    const dir = targetDir(entries.find((entry) => entry.path === state.cursor) ?? entries[0] ?? null);
    return entryMenu(
      {
        entries,
        dir,
        readOnly,
        closed: closedDir(dir),
        directoriesOnly,
        changeable: canChange(entries),
        copyable: canCopy(entries),
        canPaste: canPasteInto(dir),
        templates: closedDir(dir) ? [] : (view.templates?.(dir) ?? []),
        hostItems: entries.length === 0 ? [] : (view.menuItems?.(entries) ?? []),
      },
      {
        create: startNew,
        rename: startRename,
        move: startMove,
        clip: takeClip,
        paste: pasteInto,
        copyPath,
        remove: requestDelete,
      },
    );
  };

  return {
    targetDir,
    disabledEntry,
    closedDir,
    canChange,
    startNew,
    startRename,
    finishNaming,
    submitName,
    takeClip,
    pasteInto,
    requestDelete,
    deleteNow,
    startMove,
    canDropInto,
    dropInto,
    moveNow,
    openEntry,
    entryItems,
  };
};
