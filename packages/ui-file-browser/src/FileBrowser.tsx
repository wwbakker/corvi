/**
 * A file browser over one of several roots: an address bar (the root switcher and the folder the
 * tree starts from), a toolbar, a filter and the tree, driven from the keyboard as fully as from
 * the mouse. It knows nothing about the host: the files come from each root's `FileProvider`, and
 * the host adds to it only through the props below — decorations per row, its own menu entries,
 * "New…" templates per folder, its own icons and its own delete question.
 *
 * The tree's plain keys and the clipboard chords are its own (`keymap.ts`). Everything else is a
 * control the host's keyboard layer can reach: `FileBrowserHandle.controls()` lists them in the
 * order they are laid out, and `menu()` the menu that is open.
 */
import {
  type JSX,
  useLayoutEffect,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Effect, Fiber } from "effect";
import { DeleteDialog, MoveDialog } from "./dialogs.tsx";
import { FileIcon, iconKindOf, ToolIcon, type ToolGlyph } from "./icons.tsx";
import { commandOf, type TreeCommand } from "./keymap.ts";
import { Menu, menuItemElements, type MenuItem } from "./Menu.tsx";
import { NameField } from "./NameField.tsx";
import { createEntry, moveInto, paste, renameEntry, type Clip } from "./operations.ts";
import { ancestorsOf, isWithin, nameOf, normalizePath, parentOf } from "./paths.ts";
import {
  errorMessage,
  type EntryKind,
  type FileBrowserError,
  type FileEntry,
  type FileProvider,
  type FileRoot,
} from "./provider.ts";
import { moveCursor, typeahead, visibleRows, type Row } from "./treeModel.ts";
import { useListings } from "./useListings.ts";

export type { EntryKind, FileEntry, FileRoot } from "./provider.ts";

/** The colours a row's mark can take: git's letters, problems, and a quiet note. */
export type MarkTone = "add" | "mod" | "del" | "move" | "conflict" | "error" | "warn" | "info" | "muted";

/** What the host adds to a row. */
export type Decoration = {
  /** A short mark at the end of the row: a git letter, a problem count. */
  readonly mark?: { readonly text: string; readonly tone: MarkTone; readonly label?: string };
  /** Drawn faint: ignored, or switched off. Still opened and changed as any other. */
  readonly dimmed?: boolean;
  /** Cannot be opened, renamed, moved or deleted; it can still be copied. */
  readonly disabled?: boolean;
  /** The row's tooltip, in place of its path. */
  readonly title?: string;
};

/** One entry the host adds to a row's context menu, after the browser's own. */
export type HostMenuItem = {
  readonly label: string;
  readonly run: () => void;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
};

/** A "New…" entry for a folder: a name to start from and the content the file is made with. */
export type FileTemplate = {
  readonly label: string;
  readonly name: string;
  readonly content: Effect.Effect<string, FileBrowserError>;
};

/** What the browser changed, so the host can follow a file it shows. */
export type FileChange =
  | { readonly type: "created"; readonly path: string; readonly kind: EntryKind }
  | { readonly type: "moved"; readonly from: string; readonly to: string }
  | { readonly type: "copied"; readonly from: string; readonly to: string }
  | { readonly type: "deleted"; readonly path: string };

/** A control the host's keyboard layer can press: its element, or what pressing it does. */
export type BrowserControl = {
  readonly label: string;
  readonly element: HTMLElement | null;
  /** What pressing it does, where a click is not what the control needs (a field to focus). */
  readonly run?: () => void;
  /** Pressing it opens a menu, which `menu()` then hands over. */
  readonly keep?: boolean;
};

export type OpenMenu = {
  readonly items: () => readonly BrowserControl[];
  readonly outline: () => HTMLElement | null;
  readonly close: () => void;
};

export type FileBrowserHandle = {
  /** The browser's controls, in the order they are laid out. */
  readonly controls: () => readonly BrowserControl[];
  /** The menu that is open, if one is. */
  readonly menu: () => OpenMenu | null;
  readonly focusTree: () => void;
};

export type FileBrowserProps = {
  readonly roots: readonly FileRoot[];
  /** The root shown, when the host holds it; otherwise the browser does, starting at the first. */
  readonly root?: string;
  readonly onRootChange?: (root: string) => void;
  /** `directories` shows folders only and offers nothing for files: the pickers' mode. */
  readonly mode?: "files" | "directories";
  /** What assistive technology calls the tree. */
  readonly label?: string;
  /** The file the host shows: marked, and revealed (its folders opened) when it changes. */
  readonly selected?: string | null;
  /** Changes when the files may have changed (the host's polling): open folders are read again. */
  readonly generation?: string | number;
  readonly onOpen?: (entry: FileEntry) => void;
  /** The cursor moved: the entry it is on (or none), and the folder the tree starts from. */
  readonly onCursorChange?: (entry: FileEntry | null, top: string) => void;
  /** In `directories` mode: Enter or a double-click on a folder. */
  readonly onPick?: (dir: string) => void;
  readonly decorate?: (entry: FileEntry) => Decoration | undefined;
  readonly menuItems?: (entry: FileEntry) => readonly HostMenuItem[];
  readonly templates?: (dir: string) => readonly FileTemplate[];
  /** The host's icon for an entry; the browser's own when it gives none. */
  readonly iconFor?: (entry: FileEntry, expanded: boolean) => ReactNode | undefined;
  /** The host's question before a delete; the browser asks its own when there is none. */
  readonly confirmDelete?: (entry: FileEntry) => Effect.Effect<boolean>;
  readonly onChanged?: (change: FileChange) => void;
  /** A menu opened or closed, for a keyboard layer that numbers it. */
  readonly onMenuChange?: (open: boolean) => void;
  readonly ref?: Ref<FileBrowserHandle>;
};

/** An inline name being typed: a new entry in a folder, or a new name for one. */
type Naming =
  | {
      readonly kind: "new";
      readonly dir: string;
      readonly entryKind: EntryKind;
      readonly initial: string;
      readonly content?: Effect.Effect<string, FileBrowserError>;
    }
  | { readonly kind: "rename"; readonly entry: FileEntry };

/** An open menu; `trigger` is the button that opened it, which closes it again. */
type OpenMenuState = { readonly at: Point; readonly trigger?: HTMLElement | null } & (
  | { readonly kind: "entry"; readonly entry: FileEntry | null }
  | { readonly kind: "roots" }
  | { readonly kind: "templates"; readonly dir: string }
);

type Point = { readonly x: number; readonly y: number };

type Dialog =
  | { readonly kind: "delete"; readonly entry: FileEntry }
  | { readonly kind: "move"; readonly entry: FileEntry };

/** How long typeahead keeps adding letters to what it searches for. */
const TYPEAHEAD_MS = 700;

const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const chord = (letter: string): string => (isMac() ? `⌘${letter}` : `Ctrl+${letter}`);

/** The directories whose listings the tree needs: the top, and each open folder all of whose
 * parents below the top are open too. */
const wantedDirs = (top: string, expanded: ReadonlySet<string>): readonly string[] => [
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

export function FileBrowser(props: FileBrowserProps): JSX.Element {
  const { roots, mode = "files", decorate, onMenuChange } = props;
  const directoriesOnly = mode === "directories";
  const firstRoot = roots[0];
  if (firstRoot === undefined) throw new Error("FileBrowser needs at least one root");
  const [ownRoot, setOwnRoot] = useState(firstRoot.id);
  const rootId = props.root ?? ownRoot;
  const root = roots.find((candidate) => candidate.id === rootId) ?? firstRoot;
  const readOnly = root.readOnly === true;
  const provider = root.provider;

  // The host's open file is where the tree starts: its folders open and the cursor on it from the
  // first render, so the first cursor the host hears of is that file, not the empty tree's.
  const startAt =
    props.selected === null || props.selected === undefined || props.selected === "" ? null : props.selected;
  const [top, setTop] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(startAt === null ? [] : ancestorsOf(startAt)),
  );
  const [cursor, setCursor] = useState<string | null>(startAt);
  const [filter, setFilter] = useState("");
  /** The clip, with the root and the provider it was taken from: it pastes only there. */
  const [clip, setClip] = useState<
    (Clip & { readonly root: string; readonly provider: FileProvider }) | null
  >(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [namingError, setNamingError] = useState<string | null>(null);
  const [menu, setMenu] = useState<OpenMenuState | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [moveTarget, setMoveTarget] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingAddress, setEditingAddress] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  /** A delete or a move is running: the dialog's button waits for it rather than starting another. */
  const [busy, setBusy] = useState(false);
  /** The same, for code that runs later than the render it was made in (a host's delete question
   * answered after an earlier delete ended): the state is what the dialogs draw. */
  const running = useRef(false);
  const startRunning = (): boolean => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    return true;
  };
  const endRunning = (): void => {
    running.current = false;
    setBusy(false);
  };

  // A new root is a new tree: nothing of the old one's place applies to it. The state is reset
  // while rendering, so no commit ever pairs the new root's provider with the old one's folders.
  const [placeOf, setPlaceOf] = useState({ id: root.id, provider });
  if (placeOf.id !== root.id || placeOf.provider !== provider) {
    setPlaceOf({ id: root.id, provider });
    setBusy(false);
    setTop("");
    setExpanded(new Set());
    setCursor(null);
    setFilter("");
    setNaming(null);
    setNotice(null);
    setMenu(null);
    setDialog(null);
    setEditingAddress(false);
    setAddressError(null);
  }

  const wanted = useMemo(() => wantedDirs(top, expanded), [top, expanded]);
  const { listings, failure, reload, forget } = useListings(provider, root.id, wanted, props.generation);
  const rows = useMemo(
    () => visibleRows(listings, { top, expanded, filter, directoriesOnly }),
    [listings, top, expanded, filter, directoriesOnly],
  );
  const entryAt = useCallback(
    (path: string | null): FileEntry | null => {
      if (path === null) return null;
      for (const row of rows) if (row.type === "entry" && row.entry.path === path) return row.entry;
      return null;
    },
    [rows],
  );
  const cursorEntry = entryAt(cursor);

  const idBase = useId();
  const treeRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const rootButton = useRef<HTMLButtonElement>(null);
  const addressRef = useRef<HTMLDivElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const toolRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const typed = useRef({ text: "", at: 0 });

  // The host's callbacks are read through a ref: an operation that answers late tells the host
  // that is rendered now, not the one that was when it started.
  const host = useRef(props);
  host.current = props;

  // Operations in flight, interrupted when the root changes or the browser goes away before they
  // answer. Each belongs to an era that ends at either; an answer from an ended era (a provider
  // that finishes what it started despite the interruption) is dropped.
  const pending = useRef(new Set<Fiber.Fiber<void>>());
  const era = useRef(0);
  const endEra = useCallback((): void => {
    era.current += 1;
    running.current = false;
    for (const fiber of pending.current) Effect.runFork(Fiber.interrupt(fiber));
    pending.current.clear();
  }, []);
  const eraRoot = useRef({ id: root.id, provider });
  useLayoutEffect(() => {
    if (eraRoot.current.id === root.id && eraRoot.current.provider === provider) return;
    eraRoot.current = { id: root.id, provider };
    endEra();
  }, [root.id, provider, endEra]);
  useEffect(() => endEra, [endEra]);

  const run = useCallback(
    <A,>(
      effect: Effect.Effect<A, FileBrowserError>,
      onSuccess: (value: A) => void,
      onFailure?: (message: string) => void,
      { changes = true }: { readonly changes?: boolean } = {},
    ): void => {
      const askedIn = era.current;
      const fiber = Effect.runFork(
        effect.pipe(
          Effect.match({
            onSuccess: (value) => {
              if (era.current !== askedIn) return;
              if (changes) reload();
              onSuccess(value);
            },
            onFailure: (error) => {
              if (era.current !== askedIn) return;
              if (changes) reload();
              (onFailure ?? setNotice)(errorMessage(error));
            },
          }),
        ),
      );
      if (fiber.pollUnsafe() !== undefined) return;
      pending.current.add(fiber);
      fiber.addObserver(() => pending.current.delete(fiber));
    },
    [reload],
  );

  const focusTree = useCallback(() => treeRef.current?.focus(), []);

  /** Put the cursor on a path, opening the folders above it; a path the tree does not show from
   * its top (outside it, or the top itself) takes the top back to the root. */
  const reveal = useCallback(
    (path: string): void => {
      const inside = path !== top && isWithin(path, top);
      const from = inside ? top : "";
      if (!inside) setTop("");
      setExpanded((before) => {
        const next = new Set(before);
        for (const dir of ancestorsOf(path)) if (isWithin(dir, from) && dir !== from) next.add(dir);
        return next;
      });
      setCursor(path);
    },
    [top],
  );

  // The host's open file is revealed whenever it changes: only a new selection, not every new top
  // the person goes to, so `reveal` is read through a ref.
  const revealNow = useRef(reveal);
  revealNow.current = reveal;
  useEffect(() => {
    if (props.selected !== null && props.selected !== undefined && props.selected !== "")
      revealNow.current(props.selected);
  }, [props.selected]);

  // The host's callbacks are read through refs, so a new function each render is not a change.
  const onCursorChange = useRef(props.onCursorChange);
  onCursorChange.current = props.onCursorChange;
  // A cursor whose row is not drawn (the filter hides it, or its folder is still being listed) is
  // not news: the host keeps the last row it heard of.
  useEffect(() => {
    if (cursor !== null && cursorEntry === null) return;
    onCursorChange.current?.(cursorEntry, top);
  }, [cursor, cursorEntry, top]);

  // The cursor row comes into view when the cursor moves, once its row is drawn (after a move it
  // may wait for a listing); a re-listing that leaves the cursor where it was does not scroll.
  const unscrolled = useRef<string | null>(null);
  useEffect(() => {
    unscrolled.current = cursor;
  }, [cursor]);
  useEffect(() => {
    if (unscrolled.current === null) return;
    const row = treeRef.current?.querySelector('[aria-selected="true"]');
    if (row === null || row === undefined) return;
    row.scrollIntoView({ block: "nearest" });
    unscrolled.current = null;
  }, [cursor, rows]);

  const menuOpen = menu !== null;
  const onMenuChangeNow = useRef(onMenuChange);
  onMenuChangeNow.current = onMenuChange;
  useEffect(() => onMenuChangeNow.current?.(menuOpen), [menuOpen]);

  /** Open or fold a folder. Opening one opens the folders above it too (below the top): a folder
   * the filter shows inside a folded parent is then listed, and stays in view without the filter. */
  const toggle = (dir: string, open?: boolean): void =>
    setExpanded((before) => {
      const next = new Set(before);
      if (open ?? !next.has(dir)) {
        next.add(dir);
        for (const above of ancestorsOf(dir)) if (above !== top && isWithin(above, top)) next.add(above);
      } else next.delete(dir);
      return next;
    });

  /** The folder a new entry or a paste goes into: the cursor's folder, or the cursor's own. */
  const targetDir = (entry: FileEntry | null): string =>
    entry === null ? top : entry.kind === "directory" ? entry.path : parentOf(entry.path);

  const disabledEntry = (entry: FileEntry | null): boolean =>
    entry !== null && decorate?.(entry)?.disabled === true;
  const canChange = (entry: FileEntry | null): boolean =>
    !readOnly && entry !== null && !disabledEntry(entry);

  const startNew = (
    dir: string,
    entryKind: EntryKind,
    initial = "",
    content?: FileTemplate["content"],
  ): void => {
    if (readOnly) return;
    if (dir !== top) toggle(dir, true);
    setNamingError(null);
    setNaming({ kind: "new", dir, entryKind, initial, content });
  };
  const startRename = (entry: FileEntry | null): void => {
    if (entry === null || !canChange(entry)) return;
    setNamingError(null);
    setNaming({ kind: "rename", entry });
  };
  const finishNaming = (): void => {
    setNaming(null);
    setNamingError(null);
    focusTree();
  };
  const submitName = (name: string): void => {
    if (naming === null) return;
    // The refusal of the last try no longer stands while this one is on its way.
    setNamingError(null);
    if (naming.kind === "new") {
      const { dir, entryKind } = naming;
      run(
        createEntry(provider, dir, name, entryKind, naming.content),
        (path) => {
          finishNaming();
          setCursor(path);
          host.current.onChanged?.({ type: "created", path, kind: entryKind });
          if (entryKind === "file" && !directoriesOnly)
            host.current.onOpen?.({ name: nameOf(path), path, kind: "file" });
        },
        setNamingError,
      );
    } else {
      const from = naming.entry.path;
      run(
        renameEntry(provider, from, name),
        (to) => {
          finishNaming();
          if (to === from) return;
          followMove(from, to);
        },
        setNamingError,
      );
    }
  };

  /** Whether a clip was taken from the root shown now (the same id, over the same provider). */
  const takenHere = (held: typeof clip): held is NonNullable<typeof clip> =>
    held !== null && held.root === root.id && held.provider === provider;
  /** Whether the clip is this root's and inside `path`. */
  const clipWithin = (held: typeof clip, path: string): boolean =>
    takenHere(held) && isWithin(held.path, path);

  /** After a move: the cursor, the open folders and the clip follow the entry to its new place, and
   * what was listed under the old place is forgotten. */
  const followMove = (from: string, to: string): void => {
    forget(from);
    setExpanded(
      (before) =>
        new Set([...before].map((dir) => (isWithin(dir, from) ? `${to}${dir.slice(from.length)}` : dir))),
    );
    reveal(to);
    setClip((before) => (clipWithin(before, from) ? null : before));
    host.current.onChanged?.({ type: "moved", from, to });
  };

  const setClipFrom = (entry: FileEntry | null, clipMode: Clip["mode"]): void => {
    if (entry === null) return;
    if (clipMode === "cut" && !canChange(entry)) return;
    setClip({ mode: clipMode, path: entry.path, kind: entry.kind, root: root.id, provider });
    setNotice(null);
  };
  const clipHere = takenHere(clip);
  const canPaste = clipHere && !readOnly;
  const pasteInto = (dir: string): void => {
    if (clip === null || !canPaste) return;
    run(paste(provider, clip, dir), (to) => {
      if (clip.mode === "cut") {
        setClip(null);
        if (to !== clip.path) followMove(clip.path, to);
      } else {
        if (dir !== top) toggle(dir, true);
        setCursor(to);
        host.current.onChanged?.({ type: "copied", from: clip.path, to });
      }
    });
  };

  const requestDelete = (entry: FileEntry | null): void => {
    if (entry === null || !canChange(entry)) return;
    if (props.confirmDelete !== undefined)
      // The question changes nothing: no reload for it.
      run(
        props.confirmDelete(entry),
        (yes) => {
          if (yes) deleteNow(entry);
        },
        undefined,
        { changes: false },
      );
    else setDialog({ kind: "delete", entry });
  };
  const deleteNow = (entry: FileEntry): void => {
    // The cursor goes to the row after the entry's subtree, or the one before, or its parent.
    const entries = rows.filter((row): row is Extract<Row, { type: "entry" }> => row.type === "entry");
    const index = entries.findIndex((row) => row.entry.path === entry.path);
    const after = entries.slice(index + 1).find((row) => !isWithin(row.entry.path, entry.path));
    const before = index > 0 ? entries[index - 1] : undefined;
    const next = after?.entry.path ?? before?.entry.path ?? null;
    if (!startRunning()) return;
    run(
      provider.delete(entry.path),
      () => {
        endRunning();
        setDialog(null);
        setCursor(next);
        forget(entry.path);
        setExpanded((open) => new Set([...open].filter((dir) => !isWithin(dir, entry.path))));
        setClip((held) => (clipWithin(held, entry.path) ? null : held));
        host.current.onChanged?.({ type: "deleted", path: entry.path });
        focusTree();
      },
      (message) => {
        endRunning();
        setDialog(null);
        setNotice(message);
      },
    );
  };

  const startMove = (entry: FileEntry | null): void => {
    if (entry === null || !canChange(entry)) return;
    setMoveTarget(parentOf(entry.path));
    setMoveError(null);
    setDialog({ kind: "move", entry });
  };
  const moveNow = (entry: FileEntry, dir: string): void => {
    if (!startRunning()) return;
    run(
      moveInto(provider, entry.path, dir),
      (to) => {
        endRunning();
        setDialog(null);
        if (to !== entry.path) followMove(entry.path, to);
        focusTree();
      },
      (message) => {
        endRunning();
        setMoveError(message);
      },
    );
  };

  /** Enter on a row: a file opens, a folder folds or unfolds — or, in a picker, is the pick. A
   * click is the same but never picks: a picker's click only points at the folder. */
  const openEntry = (entry: FileEntry, how: "key" | "click"): void => {
    if (entry.kind === "directory") {
      if (directoriesOnly && how === "key") host.current.onPick?.(entry.path);
      else toggle(entry.path);
      return;
    }
    if (!disabledEntry(entry)) host.current.onOpen?.(entry);
  };

  const collapseAll = (): void => {
    setExpanded(new Set());
    setCursor((at) =>
      at === null ? null : (ancestorsOf(at).find((dir) => isWithin(dir, top) && dir !== top) ?? at),
    );
  };

  const copyPath = (entry: FileEntry): void => {
    void navigator.clipboard?.writeText(entry.path).catch(() => setNotice("The path could not be copied."));
  };

  /** A row's context menu, or the top folder's when it is opened on no row. A picker's offers
   * only a new folder, the path and the host's entries: it chooses a folder, it does not manage
   * files. */
  const entryMenuItems = (entry: FileEntry | null): readonly MenuItem[] => {
    const dir = targetDir(entry);
    if (directoriesOnly)
      return [
        ...(readOnly ? [] : [{ label: "New folder", run: () => startNew(dir, "directory") }]),
        ...(entry === null ? [] : [{ label: "Copy path", run: () => copyPath(entry) }]),
        ...(entry === null ? [] : (props.menuItems?.(entry) ?? [])).map((item, index) => ({
          ...item,
          separatorBefore: index === 0 || item.separatorBefore,
        })),
      ].map((item, index) => (index === 0 ? { ...item, separatorBefore: false } : item));
    const templates = readOnly ? [] : (props.templates?.(dir) ?? []);
    const items: MenuItem[] = [];
    if (!readOnly) {
      items.push({ label: "New file", run: () => startNew(dir, "file") });
      items.push({ label: "New folder", run: () => startNew(dir, "directory") });
      for (const template of templates)
        items.push({
          label: `New ${template.label}`,
          run: () => startNew(dir, "file", template.name, template.content),
        });
    }
    if (entry !== null) {
      const changeable = canChange(entry);
      if (!readOnly)
        items.push(
          {
            label: "Rename",
            hint: "F2",
            run: () => startRename(entry),
            disabled: !changeable,
            separatorBefore: true,
          },
          { label: "Move to…", run: () => startMove(entry), disabled: !changeable },
        );
      items.push({ label: "Copy", hint: chord("C"), run: () => setClipFrom(entry, "copy") });
      if (!readOnly)
        items.push({
          label: "Cut",
          hint: chord("X"),
          run: () => setClipFrom(entry, "cut"),
          disabled: !changeable,
        });
    }
    if (!readOnly)
      items.push({
        label: "Paste",
        hint: chord("V"),
        run: () => pasteInto(dir),
        disabled: !canPaste,
        separatorBefore: entry === null,
      });
    if (entry !== null) {
      items.push({ label: "Copy path", run: () => copyPath(entry), separatorBefore: true });
      if (!readOnly)
        items.push({
          label: "Delete",
          hint: "Del",
          run: () => requestDelete(entry),
          disabled: !canChange(entry),
          separatorBefore: true,
        });
      (props.menuItems?.(entry) ?? []).forEach((item, index) =>
        items.push({ ...item, separatorBefore: index === 0 || item.separatorBefore }),
      );
    }
    return items.map((item, index) => (index === 0 ? { ...item, separatorBefore: false } : item));
  };

  const openEntryMenu = (entry: FileEntry | null, at?: Point): void => {
    const anchor =
      at ??
      (() => {
        const row =
          entry === null ? null : treeRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
        const box = (row ?? treeRef.current)?.getBoundingClientRect();
        return box === undefined
          ? { x: 0, y: 0 }
          : { x: box.left + 24, y: row === null ? box.top : box.bottom };
      })();
    if (entryMenuItems(entry).length > 0) setMenu({ kind: "entry", at: anchor, entry });
  };
  /** A menu button opens its menu, or closes it when it is the one open. */
  const toggleMenu = (next: OpenMenuState): void =>
    setMenu((open) =>
      open !== null && open.trigger !== undefined && open.trigger !== null && open.trigger === next.trigger
        ? null
        : next,
    );
  const closeMenu = useCallback(() => {
    setMenu(null);
    // The menu's item has run by now: the focus goes back to the tree unless it moved on (a name
    // field, a dialog).
    requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement === null) focusTree();
    });
  }, [focusTree]);

  /** Where a menu is drawn: the dialog the browser is in (a modal's top layer hides the body), or
   * the body. */
  const menuContainer = (): Element => treeRef.current?.closest("dialog") ?? document.body;

  const belowButton = (button: HTMLElement | null | undefined): Point => {
    const box = button?.getBoundingClientRect();
    return box === undefined ? { x: 0, y: 0 } : { x: box.left, y: box.bottom + 2 };
  };

  const doCommand = (command: TreeCommand): void => {
    switch (command.type) {
      case "cursor": {
        const move = moveCursor(rows, cursor, command.key);
        if (move.expand !== undefined) toggle(move.expand, true);
        if (move.collapse !== undefined) toggle(move.collapse, false);
        setCursor(move.cursor);
        return;
      }
      case "open":
        if (cursorEntry !== null) openEntry(cursorEntry, "key");
        return;
      case "rename":
        startRename(cursorEntry);
        return;
      case "delete":
        requestDelete(cursorEntry);
        return;
      case "copy":
        setClipFrom(cursorEntry, "copy");
        return;
      case "cut":
        setClipFrom(cursorEntry, "cut");
        return;
      case "paste":
        pasteInto(targetDir(cursorEntry));
        return;
      case "escape":
        if (filter !== "") setFilter("");
        else if (clipHere) setClip(null);
        else setNotice(null);
        return;
      case "menu":
        openEntryMenu(cursorEntry);
        return;
      case "typeahead": {
        const now = Date.now();
        const text =
          now - typed.current.at < TYPEAHEAD_MS ? typed.current.text + command.character : command.character;
        typed.current = { text, at: now };
        // A repeated single letter cycles rather than searching for "aa".
        const search = [...text].every((c) => c === text[0]) ? command.character : text;
        setCursor(typeahead(rows, cursor, search));
        return;
      }
    }
  };

  const onTreeKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    const command = commandOf(event);
    if (command === undefined) return;
    // A picker changes no files from the keyboard; it only chooses a folder.
    if (directoriesOnly && ["copy", "cut", "paste", "rename", "delete"].includes(command.type)) return;
    // Escape with nothing to clear is not the tree's: a dialog around it closes on it.
    if (command.type === "escape" && filter === "" && !clipHere && notice === null) return;
    event.preventDefault();
    event.stopPropagation();
    doCommand(command);
  };

  // --- the address bar ---------------------------------------------------------------------

  /** Counts the address bar's tries: only the latest may answer. */
  const addressAttempt = useRef(0);
  const goTo = (typedPath: string): void => {
    // Only the latest try, while the field is still open, may answer: one the person has left
    // (Escape, or a click elsewhere), or one followed by another, says nothing when it comes back.
    const attempt = ++addressAttempt.current;
    const path = normalizePath(typedPath);
    if (path === null) {
      setAddressError(`${typedPath} is not a path inside ${root.label}.`);
      return;
    }
    // A folder lists; failing that, a file is one its folder lists (not in a picker, which shows
    // no files). What is said is the provider's own failure: a path that is neither, or a folder
    // that could not be read.
    const asDirectory = provider.list(path).pipe(Effect.as("directory" as const));
    const asFile = (notAFolder: FileBrowserError): Effect.Effect<"file", FileBrowserError> =>
      provider.list(parentOf(path)).pipe(
        // A folder above that is missing too: the path itself is what does not exist.
        Effect.catchTag("FileNotFoundError", () => Effect.fail(notAFolder)),
        Effect.flatMap((entries) =>
          entries.some((entry) => entry.path === path && entry.kind === "file")
            ? Effect.succeed("file" as const)
            : Effect.fail(notAFolder),
        ),
      );
    run(
      asDirectory.pipe(Effect.catch((error) => (directoriesOnly ? Effect.fail(error) : asFile(error)))),
      (kind) => {
        if (addressAttempt.current !== attempt) return;
        setEditingAddress(false);
        setAddressError(null);
        if (kind === "directory") {
          setTop(path);
          setCursor(null);
        } else {
          setTop(parentOf(path));
          setCursor(path);
        }
        focusTree();
      },
      (message) => {
        if (addressAttempt.current === attempt) setAddressError(message);
      },
      // Going somewhere changes no file.
      { changes: false },
    );
  };
  const closeAddress = (): void => {
    addressAttempt.current += 1;
    setEditingAddress(false);
    setAddressError(null);
  };
  const editAddress = (): void => {
    setAddressError(null);
    setEditingAddress(true);
  };

  /** A breadcrumb: the tree starts from that folder, with no row under the cursor, so the folder
   * itself is what a new entry, a paste or a picker's choice applies to. */
  const goUp = (path: string): void => {
    setTop(path);
    setCursor(null);
  };

  const crumbs = top === "" ? [] : top.split("/");

  // --- the controls, for the host's keyboard layer ----------------------------------------

  const tools: readonly {
    readonly id: string;
    readonly glyph: ToolGlyph;
    readonly label: string;
    readonly run: (button: HTMLButtonElement | null) => void;
    readonly disabled: boolean;
    readonly menu?: boolean;
  }[] = [
    ...(!readOnly && !directoriesOnly
      ? [
          {
            id: "new-file",
            glyph: "new-file" as const,
            label: "New file",
            run: () => startNew(targetDir(cursorEntry), "file"),
            disabled: false,
          },
        ]
      : []),
    ...(!readOnly
      ? [
          {
            id: "new-folder",
            glyph: "new-folder" as const,
            label: "New folder",
            run: () => startNew(targetDir(cursorEntry), "directory"),
            disabled: false,
          },
        ]
      : []),
    ...(!readOnly && !directoriesOnly && (props.templates?.(targetDir(cursorEntry)).length ?? 0) > 0
      ? [
          {
            id: "templates",
            glyph: "template" as const,
            label: "New from a template",
            run: (button: HTMLButtonElement | null) =>
              toggleMenu({
                kind: "templates",
                at: belowButton(button),
                trigger: button,
                dir: targetDir(cursorEntry),
              }),
            disabled: false,
            menu: true,
          },
        ]
      : []),
    {
      id: "actions",
      glyph: "actions",
      label: cursorEntry === null ? "Actions for the folder" : `Actions for ${cursorEntry.name}`,
      run: (button) =>
        toggleMenu({ kind: "entry", at: belowButton(button), trigger: button, entry: cursorEntry }),
      // A read-only root's folder has no actions: nothing to make, and nothing chosen to copy.
      disabled: entryMenuItems(cursorEntry).length === 0,
      menu: true,
    },
    {
      id: "collapse",
      glyph: "collapse",
      label: "Collapse all folders",
      run: () => collapseAll(),
      disabled: expanded.size === 0,
    },
  ];

  const openMenu = (): OpenMenu | null =>
    menu === null
      ? null
      : {
          items: () =>
            menuItemElements(menuRef.current).map((element) => ({
              label: element.textContent ?? "",
              element,
            })),
          outline: () => menuRef.current,
          close: closeMenu,
        };

  useImperativeHandle(props.ref, (): FileBrowserHandle => ({
    controls: () => [
      ...(roots.length > 1 ? [{ label: "Switch root", element: rootButton.current, keep: true }] : []),
      { label: "Go to a path", element: addressRef.current, run: editAddress },
      ...tools.map((tool) => ({
        label: tool.label,
        element: toolRefs.current.get(tool.id) ?? null,
        keep: tool.menu,
      })),
      { label: "Filter", element: filterInput.current, run: () => filterInput.current?.focus() },
    ],
    menu: openMenu,
    focusTree,
  }));

  // --- rendering ---------------------------------------------------------------------------

  const rowId = (index: number): string => `${idBase}-row-${index}`;
  const cursorIndex = rows.findIndex((row) => row.type === "entry" && row.entry.path === cursor);
  const needle = filter.trim().toLowerCase();

  const highlighted = (name: string): ReactNode => {
    const at = needle === "" ? -1 : name.toLowerCase().indexOf(needle);
    if (at < 0) return name;
    return (
      <>
        {name.slice(0, at)}
        <mark className="fb-match">{name.slice(at, at + needle.length)}</mark>
        {name.slice(at + needle.length)}
      </>
    );
  };

  const nameRow = (key: string, depth: number, field: JSX.Element): JSX.Element => (
    <div
      key={key}
      className="fb-row fb-row-naming"
      role="none"
      style={{ paddingInlineStart: `${6 + depth * 14}px` }}
    >
      {field}
    </div>
  );

  const newField = (dir: string, depth: number): JSX.Element | null =>
    naming?.kind === "new" && naming.dir === dir
      ? nameRow(
          `new:${dir}`,
          depth,
          <>
            <span className="fb-chevron" aria-hidden="true" />
            <FileIcon kind={naming.entryKind === "directory" ? "folder" : "file"} />
            <NameField
              label={
                naming.entryKind === "directory"
                  ? `Name of the new folder in ${dir === "" ? root.label : dir}`
                  : `Name of the new file in ${dir === "" ? root.label : dir}`
              }
              initial={naming.initial}
              isNew
              error={namingError}
              onSubmit={submitName}
              onCancel={finishNaming}
            />
          </>,
        )
      : null;

  const renderedRows: JSX.Element[] = [];
  const topField = newField(top, 0);
  if (topField !== null) renderedRows.push(topField);
  rows.forEach((row, index) => {
    if (row.type === "placeholder") {
      renderedRows.push(
        <div
          key={`placeholder:${row.dir}`}
          className="fb-placeholder"
          role="none"
          style={{ paddingInlineStart: `${6 + row.depth * 14 + 20}px` }}
        >
          {row.state === "loading" ? "loading…" : "empty"}
        </div>,
      );
      return;
    }
    const { entry, depth } = row;
    const decoration = decorate?.(entry);
    if (naming?.kind === "rename" && naming.entry.path === entry.path) {
      renderedRows.push(
        nameRow(
          `rename:${entry.path}`,
          depth,
          <>
            <span className="fb-chevron" aria-hidden="true" />
            {props.iconFor?.(entry, row.expanded) ?? <FileIcon kind={iconKindOf(entry, row.expanded)} />}
            <NameField
              label={`New name for ${entry.path}`}
              initial={entry.name}
              isNew={false}
              error={namingError}
              onSubmit={submitName}
              onCancel={finishNaming}
            />
          </>,
        ),
      );
      return;
    }
    const classes = ["fb-row"];
    if (entry.path === cursor) classes.push("fb-cursor");
    if (entry.path === props.selected) classes.push("fb-open");
    if (decoration?.dimmed === true) classes.push("fb-dimmed");
    if (decoration?.disabled === true) classes.push("fb-disabled");
    if (clipHere && clip.mode === "cut" && isWithin(entry.path, clip.path)) classes.push("fb-cut");
    renderedRows.push(
      <div
        key={entry.path}
        id={rowId(index)}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={entry.kind === "directory" ? row.expanded : undefined}
        aria-selected={entry.path === cursor}
        aria-disabled={decoration?.disabled === true ? true : undefined}
        aria-label={
          decoration?.mark?.label === undefined ? entry.name : `${entry.name}, ${decoration.mark.label}`
        }
        data-path={entry.path}
        className={classes.join(" ")}
        style={{ paddingInlineStart: `${6 + depth * 14}px` }}
        title={decoration?.title ?? entry.path}
        onMouseDown={(event) => {
          // The tree keeps the focus: rows are not focusable themselves.
          if (event.button === 0) event.preventDefault();
        }}
        onClick={() => {
          setCursor(entry.path);
          focusTree();
          openEntry(entry, "click");
        }}
        onDoubleClick={() => {
          if (directoriesOnly && entry.kind === "directory") host.current.onPick?.(entry.path);
        }}
        onContextMenu={(event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          setCursor(entry.path);
          openEntryMenu(entry, { x: event.clientX, y: event.clientY });
        }}
      >
        <span className="fb-chevron" aria-hidden="true">
          {entry.kind === "directory" && (
            <span className={row.expanded ? "fb-chevron-open" : undefined}>
              <ToolIcon glyph="chevron" />
            </span>
          )}
        </span>
        {props.iconFor?.(entry, row.expanded) ?? <FileIcon kind={iconKindOf(entry, row.expanded)} />}
        <span className="fb-name">{highlighted(entry.name)}</span>
        {decoration?.mark !== undefined && (
          <span className={`fb-mark fb-tone-${decoration.mark.tone}`} aria-hidden="true">
            {decoration.mark.text}
          </span>
        )}
      </div>,
    );
    if (entry.kind === "directory" && row.expanded) {
      const field = newField(entry.path, depth + 1);
      if (field !== null) renderedRows.push(field);
    }
  });

  const shownNotice = notice ?? failure?.message ?? null;

  return (
    <div className={`fb${directoriesOnly ? " fb-directories" : ""}`} data-root={root.id}>
      <div className="fb-address">
        {roots.length > 1 ? (
          <button
            ref={rootButton}
            type="button"
            className="fb-root"
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "roots"}
            title="Switch root"
            onClick={() =>
              toggleMenu({ kind: "roots", at: belowButton(rootButton.current), trigger: rootButton.current })
            }
          >
            {root.label}
            {readOnly && <span className="fb-read-only">read-only</span>}
            <span className="fb-root-caret" aria-hidden="true">
              ▾
            </span>
          </button>
        ) : (
          <span className="fb-root fb-root-single">
            {root.label}
            {readOnly && <span className="fb-read-only">read-only</span>}
          </span>
        )}
        {editingAddress ? (
          <span className="fb-path-edit">
            <input
              className="fb-path-input"
              aria-label={`Path inside ${root.label}`}
              aria-invalid={addressError !== null}
              defaultValue={top}
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              placeholder="path/inside/the/root"
              spellCheck={false}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  event.preventDefault();
                  goTo(event.currentTarget.value);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  closeAddress();
                  focusTree();
                }
              }}
              onBlur={closeAddress}
            />
          </span>
        ) : (
          <div
            ref={addressRef}
            className="fb-crumbs"
            role="navigation"
            aria-label="Folder"
            title="Click the empty space to type a path"
            onClick={(event) => {
              if (event.target === event.currentTarget) editAddress();
            }}
          >
            <button
              type="button"
              className="fb-crumb"
              onClick={() => goUp("")}
              aria-current={top === "" ? "location" : undefined}
            >
              /
            </button>
            {crumbs.map((part, index) => {
              const path = crumbs.slice(0, index + 1).join("/");
              return (
                <span key={path} className="fb-crumb-part">
                  {index > 0 && (
                    <span className="fb-crumb-sep" aria-hidden="true">
                      /
                    </span>
                  )}
                  <button
                    type="button"
                    className="fb-crumb"
                    onClick={() => goUp(path)}
                    aria-current={path === top ? "location" : undefined}
                  >
                    {part}
                  </button>
                </span>
              );
            })}
            <button
              type="button"
              className="fb-crumb-edit"
              aria-label="Type a path"
              title="Type a path"
              onClick={editAddress}
            >
              …
            </button>
          </div>
        )}
      </div>
      {addressError !== null && (
        <p className="fb-notice fb-notice-error" role="alert">
          {addressError}
        </p>
      )}
      <div className="fb-toolbar" role="toolbar" aria-label="File actions">
        {tools.map((tool) => (
          <button
            key={tool.id}
            ref={(button) => {
              toolRefs.current.set(tool.id, button);
            }}
            type="button"
            className="fb-tool"
            aria-label={tool.label}
            title={tool.label}
            aria-haspopup={tool.menu === true ? "menu" : undefined}
            disabled={tool.disabled}
            onClick={(event) => tool.run(event.currentTarget)}
          >
            <ToolIcon glyph={tool.glyph} />
          </button>
        ))}
        <input
          ref={filterInput}
          className="fb-filter"
          type="search"
          aria-label="Filter the loaded files"
          placeholder="Filter"
          value={filter}
          spellCheck={false}
          onChange={(event) => setFilter(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              if (filter !== "") setFilter("");
              else focusTree();
            } else if (event.key === "ArrowDown" || event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              const first = rows.find((row) => row.type === "entry" && (needle === "" || row.match));
              if (first !== undefined && first.type === "entry") setCursor(first.entry.path);
              focusTree();
            }
          }}
        />
        <button
          type="button"
          className="fb-tool fb-keys-toggle"
          aria-label="Keys"
          title="Keys"
          aria-expanded={showKeys}
          onClick={() => setShowKeys((shown) => !shown)}
        >
          <ToolIcon glyph="keys" />
        </button>
      </div>
      {showKeys && <KeyList directoriesOnly={directoriesOnly} />}
      {clipHere && clip !== null && (
        <p className="fb-clip">
          {clip.mode === "cut" ? "Cut" : "Copied"} <code>{clip.path}</code> — paste with {chord("V")}, Escape
          to clear
        </p>
      )}
      <div
        ref={treeRef}
        className="fb-tree"
        role="tree"
        aria-label={props.label ?? `Files in ${root.label}`}
        aria-activedescendant={cursorIndex >= 0 ? rowId(cursorIndex) : undefined}
        tabIndex={0}
        onKeyDown={onTreeKeyDown}
        onContextMenu={(event) => {
          event.preventDefault();
          openEntryMenu(null, { x: event.clientX, y: event.clientY });
        }}
      >
        {renderedRows}
      </div>
      {shownNotice !== null && (
        <p className="fb-notice fb-notice-error" role="alert">
          {shownNotice}
        </p>
      )}
      {menu?.kind === "entry" && (
        <Menu
          label={
            menu.entry === null
              ? `Actions for ${top === "" ? root.label : top}`
              : `Actions for ${menu.entry.name}`
          }
          items={entryMenuItems(menu.entry)}
          at={menu.at}
          onClose={closeMenu}
          menuRef={menuRef}
          trigger={menu.trigger}
          container={menuContainer()}
        />
      )}
      {menu?.kind === "roots" && (
        <Menu
          label="Roots"
          items={roots.map((candidate) => ({
            label: candidate.readOnly === true ? `${candidate.label} (read-only)` : candidate.label,
            run: () => {
              setOwnRoot(candidate.id);
              props.onRootChange?.(candidate.id);
            },
            disabled: candidate.id === root.id,
          }))}
          at={menu.at}
          onClose={closeMenu}
          menuRef={menuRef}
          trigger={menu.trigger}
          container={menuContainer()}
        />
      )}
      {menu?.kind === "templates" && (
        <Menu
          label="New from a template"
          items={(props.templates?.(menu.dir) ?? []).map((template) => ({
            label: template.label,
            run: () => startNew(menu.dir, "file", template.name, template.content),
          }))}
          at={menu.at}
          onClose={closeMenu}
          menuRef={menuRef}
          trigger={menu.trigger}
          container={menuContainer()}
        />
      )}
      {dialog?.kind === "delete" && (
        <DeleteDialog
          entry={dialog.entry}
          busy={busy}
          onConfirm={() => deleteNow(dialog.entry)}
          onCancel={() => {
            setDialog(null);
            focusTree();
          }}
        />
      )}
      {dialog?.kind === "move" && (
        <MoveDialog
          entry={dialog.entry}
          target={moveTarget}
          error={moveError}
          busy={busy}
          onMove={() => moveNow(dialog.entry, moveTarget)}
          onCancel={() => {
            setDialog(null);
            focusTree();
          }}
        >
          <FileBrowser
            roots={[root]}
            mode="directories"
            label={`Folders in ${root.label}`}
            selected={parentOf(dialog.entry.path) === "" ? null : parentOf(dialog.entry.path)}
            onCursorChange={(entry, pickerTop) => setMoveTarget(entry?.path ?? pickerTop)}
            onPick={(dir) => moveNow(dialog.entry, dir)}
            // A folder made in the picker is made in this tree's root too: this tree lists it,
            // and the host hears of it as of any other.
            onChanged={(change) => {
              reload();
              host.current.onChanged?.(change);
            }}
          />
        </MoveDialog>
      )}
    </div>
  );
}

function KeyList({ directoriesOnly }: { readonly directoriesOnly: boolean }): JSX.Element {
  const lines: readonly (readonly [string, string])[] = [
    ["↑ ↓", "move"],
    ["← →", "fold, unfold, parent, first child"],
    ["Home End", "first, last"],
    ["Enter", directoriesOnly ? "choose the folder" : "open the file, fold or unfold the folder"],
    // A picker chooses a folder: it renames, deletes and moves nothing from the keyboard.
    ...(directoriesOnly
      ? []
      : ([
          ["F2", "rename"],
          ["Del", "delete"],
          [`${chord("C")} ${chord("X")} ${chord("V")}`, "copy, cut, paste"],
        ] as const)),
    ["Shift+F10", "the menu"],
    ["a–z", "jump to a name"],
    ["Esc", directoriesOnly ? "clear the filter" : "clear the filter, then the cut"],
  ];
  return (
    <dl className="fb-keys">
      {lines.map(([keys, what]) => (
        <div key={keys} className="fb-key-line">
          <dt>
            <kbd>{keys}</kbd>
          </dt>
          <dd>{what}</dd>
        </div>
      ))}
    </dl>
  );
}
