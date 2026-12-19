/**
 * The browser's public types: what a host passes in (its roots, decorations, menu entries,
 * templates, icons, delete question) and what it gets back (changes, and the handle its keyboard
 * layer presses the browser's controls through). `FileBrowser.tsx` exports them.
 */
import type { ReactNode, Ref } from "react";
import type { Effect } from "effect";
import type { EntryKind, FileBrowserError, FileEntry, FileRoot } from "./provider.ts";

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
  /** Opens and is copied, but is not renamed, moved, cut or deleted; and on a folder, nothing is
   * made, pasted, dropped or moved into it. A host's record it shows but the provider refuses to
   * change, rather than an offer that ends in a refusal. */
  readonly readOnly?: boolean;
  /** Stays where it is, once: not renamed, moved, copied, cut or deleted. Unlike `readOnly`, what is in a folder
   * that is fixed is made, changed and moved as anywhere else. */
  readonly fixed?: boolean;
  /** The row's tooltip, in place of its path. */
  readonly title?: string;
  /** A folder that is one thing to the host: Enter or a click opens it (`onOpen`) as well
   * as folding it. */
  readonly opens?: boolean;
};

/** One entry the host adds to a row's context menu, after the browser's own. */
export type HostMenuItem = {
  readonly label: string;
  readonly run: () => void;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
};

/** A "New…" entry for a folder: a name to start from and the content the file is made with, given
 * the name typed when the content says it. */
export type FileTemplate = {
  readonly label: string;
  readonly name: string;
  readonly content:
    Effect.Effect<string, FileBrowserError> | ((name: string) => Effect.Effect<string, FileBrowserError>);
  /** Made as a folder of the name typed, holding one file of this name with the content, rather
   * than as a file: a thing that is a folder with its main file in it. The file opens. */
  readonly inFolder?: string;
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

/** What changes when files may have changed: one value for the whole root, or one per folder, for a
 * host whose root is made of parts that change apart. Only folders whose value moved are read
 * again. */
export type Generation = string | number | ((dir: string) => string | number);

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
  /** The folder the tree starts from when a root's view comes in (its top, as the address bar
   * shows it); the root itself when absent. A picker opens on the directory it was asked for. */
  readonly start?: string;
  /** The folders open when a root's view comes in, beside those leading to `selected`: what the
   * host remembered of this root (`onExpandedChange`). Read once per root, like `start`. */
  readonly expanded?: ReadonlySet<string>;
  /** The folders open now, each time that changes: for the host to remember. */
  readonly onExpandedChange?: (open: ReadonlySet<string>) => void;
  /** Changes when the files may have changed (the host's polling): open folders are read again. */
  readonly generation?: Generation;
  readonly onOpen?: (entry: FileEntry) => void;
  /** The cursor moved: the entry it is on (or none), and the folder the tree starts from. */
  readonly onCursorChange?: (entry: FileEntry | null, top: string) => void;
  /** In `directories` mode: Enter or a double-click on a folder. `false` says it is not a pick
   * (a repository browser's plain folder, say), and the folder opens or closes as it would on Enter
   * outside a picker. */
  readonly onPick?: (dir: string) => boolean | void;
  readonly decorate?: (entry: FileEntry) => Decoration | undefined;
  /** The host's entries for the menu of one row or of several selected (in row order). */
  readonly menuItems?: (entries: readonly FileEntry[]) => readonly HostMenuItem[];
  readonly templates?: (dir: string) => readonly FileTemplate[];
  /** The host's icon for an entry; the browser's own when it gives none. */
  readonly iconFor?: (entry: FileEntry, expanded: boolean) => ReactNode | undefined;
  /** The host's question before a delete, asked once for every entry about to go; the browser
   * asks its own when there is none. Its own says only that the delete cannot be undone, which is
   * all there is to say of a folder no version control keeps (a workspace's or the shipped files).
   * A host that can say more asks its own: Corvi's Files tab names what git cannot bring back. */
  readonly confirmDelete?: (entries: readonly FileEntry[]) => Effect.Effect<boolean>;
  /** The host's reason to refuse a path for a new, renamed, moved, pasted or dropped entry (a name
   * its server keeps for itself), checked before anything is sent; undefined when it is fine. The
   * reason is shown where the browser shows its own refusals. */
  readonly checkPath?: (path: string) => string | undefined;
  readonly onChanged?: (change: FileChange) => void;
  /** A menu opened or closed, for a keyboard layer that numbers it. */
  readonly onMenuChange?: (open: boolean) => void;
  readonly ref?: Ref<FileBrowserHandle>;
};
