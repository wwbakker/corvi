/**
 * Dragging rows onto a folder. A drag carries what the menu would act on (`targets`): a selected
 * row takes the selection along, another row is selected alone first. It lands in the folder row
 * it is over, in the folder of the file row it is over, or in the tree's top below the rows. A
 * plain drop moves; Ctrl (Option on macOS) copies. Only this view's own drags are dropped: a file
 * from the desktop, or text from another app, is not a drag of entries, and gets no highlight.
 *
 * What a drag carries is kept here, not in `dataTransfer`, which other views and apps can read:
 * `dataTransfer` gets the paths as plain text, for a drop into an editor or a terminal.
 */
import { type DragEvent, useEffect, useRef } from "react";
import { reduce, targets, type Action, type ViewState } from "./browserState.ts";
import type { EntryActions } from "./entryActions.ts";
import { parentOf } from "./paths.ts";
import type { FileEntry } from "./provider.ts";
import { isMac } from "./Toolbar.tsx";

/** How long a drag rests on a folded folder before it unfolds. */
const UNFOLD_AFTER_MS = 700;

export type DragView = {
  readonly state: ViewState;
  readonly drawn: readonly FileEntry[];
  readonly directoriesOnly: boolean;
  readonly actions: EntryActions;
  readonly dispatch: (action: Action) => void;
};

export type DragHandlers = {
  readonly draggable: (entry: FileEntry) => boolean;
  readonly onDragStart: (event: DragEvent<HTMLElement>) => void;
  /** For `dragenter` and `dragover` both: a drop target accepts the drag on each. */
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
};

/** The row an event happened on, if it is a drawn entry's. */
const entryAt = (event: DragEvent<HTMLElement>, drawn: readonly FileEntry[]): FileEntry | undefined => {
  const { target } = event;
  // A drag can be over a row's text itself, which is a node but not an element.
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  const path = element?.closest<HTMLElement>("[data-path]")?.dataset.path;
  return path === undefined ? undefined : drawn.find((entry) => entry.path === path);
};

const copies = (event: DragEvent<HTMLElement>): boolean => (isMac() ? event.altKey : event.ctrlKey);

export const useDragDrop = (view: DragView): DragHandlers => {
  const dragging = useRef<readonly FileEntry[] | null>(null);
  const unfold = useRef<{ readonly dir: string; readonly timer: ReturnType<typeof setTimeout> } | null>(null);
  const { state, drawn, actions, dispatch } = view;

  const stopUnfold = (): void => {
    if (unfold.current !== null) clearTimeout(unfold.current.timer);
    unfold.current = null;
  };
  // A view that goes during a drag leaves no timer behind.
  useEffect(() => stopUnfold, []);
  const end = (): void => {
    dragging.current = null;
    stopUnfold();
    dispatch({ type: "dropTargetChanged", dir: null });
  };
  /** Where a drop on this event's row (or below the rows) lands. */
  const landing = (entry: FileEntry | undefined): string =>
    entry === undefined ? state.top : entry.kind === "directory" ? entry.path : parentOf(entry.path);

  const draggable = (entry: FileEntry): boolean => !view.directoriesOnly && actions.canChange([entry]);

  const onDragStart = (event: DragEvent<HTMLElement>): void => {
    const entry = entryAt(event, drawn);
    if (entry === undefined || !draggable(entry)) {
      event.preventDefault();
      return;
    }
    const focused: Action = { type: "cursorFocused", path: entry.path };
    dispatch(focused);
    const entries = targets(reduce(state, focused), drawn);
    if (!actions.canChange(entries)) {
      event.preventDefault();
      return;
    }
    dragging.current = entries;
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setData("text/plain", entries.map((dragged) => dragged.path).join("\n"));
  };

  const onDragOver = (event: DragEvent<HTMLElement>): void => {
    const entries = dragging.current;
    if (entries === null) return; // not ours: no drop, no highlight
    const entry = entryAt(event, drawn);
    const dir = landing(entry);
    if (!actions.canDropInto(entries, dir)) {
      stopUnfold();
      dispatch({ type: "dropTargetChanged", dir: null });
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = copies(event) ? "copy" : "move";
    dispatch({ type: "dropTargetChanged", dir });
    // Resting on a folded folder unfolds it, so a drop can go deeper.
    const folded = entry?.kind === "directory" && !state.expanded.has(entry.path) ? entry.path : null;
    if (folded === null) stopUnfold();
    else if (unfold.current?.dir !== folded) {
      stopUnfold();
      unfold.current = {
        dir: folded,
        timer: setTimeout(() => {
          unfold.current = null;
          dispatch({ type: "opened", dir: folded });
        }, UNFOLD_AFTER_MS),
      };
    }
  };

  const onDragLeave = (event: DragEvent<HTMLElement>): void => {
    // Leaving a row for another inside the tree is not leaving the tree. Where the browser does
    // not say what the drag went into, the pointer's place says it.
    const into = event.relatedTarget;
    if (into instanceof Node) {
      if (event.currentTarget.contains(into)) return;
    } else {
      const box = event.currentTarget.getBoundingClientRect();
      const { clientX: x, clientY: y } = event;
      if ((x !== 0 || y !== 0) && x >= box.left && x < box.right && y >= box.top && y < box.bottom) return;
    }
    stopUnfold();
    dispatch({ type: "dropTargetChanged", dir: null });
  };

  const onDrop = (event: DragEvent<HTMLElement>): void => {
    const entries = dragging.current;
    if (entries === null) return;
    event.preventDefault();
    const dir = landing(entryAt(event, drawn));
    const copy = copies(event);
    end();
    actions.dropInto(entries, dir, copy);
  };

  return { draggable, onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd: end };
};
