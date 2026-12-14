/**
 * What a view does to its entries: new, rename, clip and paste, delete, move, open, copy the path,
 * and the context menu that offers them. Each answer goes back to the view as an action; the view
 * hands in what it is now (its state, its rows, the clip) and what it reaches (the provider, the
 * operations runner, the host).
 */
import type { RefObject } from "react";
import type { Action, ViewState } from "./browserState.ts";
import { entryMenu } from "./entryMenu.ts";
import type { MenuItem } from "./Menu.tsx";
import { createEntry, moveInto, paste, renameEntry, type Clip } from "./operations.ts";
import { isWithin, nameOf, parentOf } from "./paths.ts";
import type { EntryKind, FileEntry, FileRoot } from "./provider.ts";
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
  readonly onClip: (clip: Clip | null) => void;
  readonly onClipGone: (path: string) => void;
};

export type EntryActions = {
  /** The folder a new entry or a paste goes into: the entry's folder, or the entry's own. */
  readonly targetDir: (entry: FileEntry | null) => string;
  readonly disabledEntry: (entry: FileEntry | null) => boolean;
  readonly canChange: (entry: FileEntry | null) => boolean;
  readonly startNew: (dir: string, entryKind: EntryKind, template?: FileTemplate) => void;
  readonly startRename: (entry: FileEntry | null) => void;
  readonly finishNaming: () => void;
  readonly submitName: (name: string) => void;
  readonly takeClip: (entry: FileEntry | null, mode: Clip["mode"]) => void;
  readonly pasteInto: (dir: string) => void;
  readonly requestDelete: (entry: FileEntry | null) => void;
  readonly deleteNow: (entry: FileEntry) => void;
  readonly startMove: (entry: FileEntry | null) => void;
  readonly moveNow: (entry: FileEntry, dir: string) => void;
  readonly openEntry: (entry: FileEntry, how: "key" | "click") => void;
  readonly entryItems: (entry: FileEntry | null) => readonly MenuItem[];
};

export const entryActions = (view: EntryActionsView): EntryActions => {
  const { state, rows, clip, directoriesOnly, dispatch, run, forget, focusTree, decorate } = view;
  const { top, naming } = state;
  const provider = view.root.provider;
  const readOnly = view.root.readOnly === true;

  /** The folder a new entry or a paste goes into: the cursor's folder, or the cursor's own. */
  const targetDir = (entry: FileEntry | null): string =>
    entry === null ? top : entry.kind === "directory" ? entry.path : parentOf(entry.path);
  const disabledEntry = (entry: FileEntry | null): boolean =>
    entry !== null && decorate?.(entry)?.disabled === true;
  const canChange = (entry: FileEntry | null): boolean =>
    !readOnly && entry !== null && !disabledEntry(entry);
  const canPaste = clip !== null && !readOnly;

  const startNew = (dir: string, entryKind: EntryKind, template?: FileTemplate): void => {
    if (readOnly) return;
    dispatch({
      type: "namingStarted",
      naming: { kind: "new", dir, entryKind, initial: template?.name ?? "", content: template?.content },
    });
  };
  const startRename = (entry: FileEntry | null): void => {
    if (entry === null || !canChange(entry)) return;
    dispatch({ type: "namingStarted", naming: { kind: "rename", entry } });
  };
  const finishNaming = (): void => {
    dispatch({ type: "namingEnded" });
    focusTree();
  };

  /** After a move: the cursor and the open folders follow the entry to its new place, what was
   * listed under the old place is forgotten, and a clip of it is gone. */
  const followMove = (from: string, to: string): void => {
    forget(from);
    dispatch({ type: "moved", from, to });
    view.onClipGone(from);
    view.host.current.onChanged?.({ type: "moved", from, to });
  };

  const submitName = (name: string): void => {
    if (naming === null) return;
    dispatch({ type: "namingSubmitted" });
    const refused = (message: string): void => dispatch({ type: "namingRefused", message });
    if (naming.kind === "new") {
      const { dir, entryKind } = naming;
      run(createEntry(provider, dir, name, entryKind, naming.content), {
        onSuccess: (path) => {
          dispatch({ type: "created", path });
          focusTree();
          view.host.current.onChanged?.({ type: "created", path, kind: entryKind });
          if (entryKind === "file" && !directoriesOnly)
            view.host.current.onOpen?.({ name: nameOf(path), path, kind: "file" });
        },
        onFailure: refused,
      });
    } else {
      const from = naming.entry.path;
      run(renameEntry(provider, from, name), {
        onSuccess: (to) => {
          finishNaming();
          if (to !== from) followMove(from, to);
        },
        onFailure: refused,
      });
    }
  };

  const takeClip = (entry: FileEntry | null, mode: Clip["mode"]): void => {
    if (entry === null) return;
    if (mode === "cut" && !canChange(entry)) return;
    view.onClip({ mode, path: entry.path, kind: entry.kind });
    dispatch({ type: "noticed", message: null });
  };
  const pasteInto = (dir: string): void => {
    if (clip === null || !canPaste) return;
    const held = clip;
    run(paste(provider, held, dir), {
      onSuccess: (to) => {
        if (held.mode === "cut") {
          view.onClip(null);
          if (to !== held.path) followMove(held.path, to);
        } else {
          dispatch({ type: "copied", into: dir, to });
          view.host.current.onChanged?.({ type: "copied", from: held.path, to });
        }
      },
    });
  };

  const deleteNow = (entry: FileEntry): void => {
    // The cursor goes to the row after the entry's subtree, or the one before, or its parent.
    const entries = rows.filter((row): row is Extract<Row, { type: "entry" }> => row.type === "entry");
    const index = entries.findIndex((row) => row.entry.path === entry.path);
    const after = entries.slice(index + 1).find((row) => !isWithin(row.entry.path, entry.path));
    const before = index > 0 ? entries[index - 1] : undefined;
    const next = after?.entry.path ?? before?.entry.path ?? null;
    run(provider.delete(entry.path), {
      holds: true,
      onSuccess: () => {
        dispatch({ type: "dialogClosed" });
        forget(entry.path);
        dispatch({ type: "deleted", path: entry.path, next });
        view.onClipGone(entry.path);
        view.host.current.onChanged?.({ type: "deleted", path: entry.path });
        focusTree();
      },
      onFailure: (message) => {
        dispatch({ type: "dialogClosed" });
        dispatch({ type: "noticed", message });
      },
    });
  };
  const requestDelete = (entry: FileEntry | null): void => {
    if (entry === null || !canChange(entry)) return;
    const ask = view.confirmDelete;
    if (ask === undefined) dispatch({ type: "dialogOpened", dialog: { kind: "delete", entry } });
    // The question changes nothing: no reload for it.
    else run(ask(entry), { changes: false, onSuccess: (yes) => yes && deleteNow(entry) });
  };

  const startMove = (entry: FileEntry | null): void => {
    if (entry === null || !canChange(entry)) return;
    dispatch({
      type: "dialogOpened",
      dialog: { kind: "move", entry, target: parentOf(entry.path), error: null },
    });
  };
  const moveNow = (entry: FileEntry, dir: string): void => {
    run(moveInto(provider, entry.path, dir), {
      holds: true,
      onSuccess: (to) => {
        dispatch({ type: "dialogClosed" });
        if (to !== entry.path) followMove(entry.path, to);
        focusTree();
      },
      onFailure: (message) => dispatch({ type: "moveFailed", message }),
    });
  };

  /** Enter on a row: a file opens, a folder folds or unfolds — or, in a picker, is the pick. A
   * click is the same but never picks: a picker's click only points at the folder. */
  const openEntry = (entry: FileEntry, how: "key" | "click"): void => {
    if (entry.kind === "directory") {
      if (directoriesOnly && how === "key") view.host.current.onPick?.(entry.path);
      else dispatch({ type: "toggled", dir: entry.path });
      return;
    }
    if (!disabledEntry(entry)) view.host.current.onOpen?.(entry);
  };

  const copyPath = (entry: FileEntry): void => {
    void navigator.clipboard
      ?.writeText(entry.path)
      .catch(() => dispatch({ type: "noticed", message: "The path could not be copied." }));
  };

  const entryItems = (entry: FileEntry | null): readonly MenuItem[] => {
    const dir = targetDir(entry);
    return entryMenu(
      {
        entry,
        dir,
        readOnly,
        directoriesOnly,
        changeable: canChange(entry),
        canPaste,
        templates: readOnly ? [] : (view.templates?.(dir) ?? []),
        hostItems: entry === null ? [] : (view.menuItems?.(entry) ?? []),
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
    moveNow,
    openEntry,
    entryItems,
  };
};
