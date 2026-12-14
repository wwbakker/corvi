/**
 * A row's context menu, or its folder's when it is opened on no row: the browser's own entries,
 * then the host's. A read-only root offers nothing that changes it; a picker (directories-only)
 * offers only a new folder, the path and the host's entries — it chooses a folder, it does not
 * manage files.
 */
import type { MenuItem } from "./Menu.tsx";
import type { Clip } from "./operations.ts";
import type { EntryKind, FileEntry } from "./provider.ts";
import { chord } from "./Toolbar.tsx";
import type { FileTemplate, HostMenuItem } from "./types.ts";

export type EntryMenuContext = {
  /** The row, or none for the folder the tree starts from. */
  readonly entry: FileEntry | null;
  /** The folder a new entry or a paste goes into. */
  readonly dir: string;
  readonly readOnly: boolean;
  readonly directoriesOnly: boolean;
  /** The row may be renamed, moved, cut and deleted (not disabled by the host). */
  readonly changeable: boolean;
  readonly canPaste: boolean;
  readonly templates: readonly FileTemplate[];
  readonly hostItems: readonly HostMenuItem[];
};

export type EntryMenuActions = {
  readonly create: (dir: string, kind: EntryKind, template?: FileTemplate) => void;
  readonly rename: (entry: FileEntry) => void;
  readonly move: (entry: FileEntry) => void;
  readonly clip: (entry: FileEntry, mode: Clip["mode"]) => void;
  readonly paste: (dir: string) => void;
  readonly copyPath: (entry: FileEntry) => void;
  readonly remove: (entry: FileEntry) => void;
};

/** The host's entries after the browser's, set apart by a line. */
const hostEntries = (items: readonly HostMenuItem[]): readonly MenuItem[] =>
  items.map((item, index) => ({ ...item, separatorBefore: index === 0 || item.separatorBefore }));

/** No line above the first entry. */
const tidy = (items: readonly MenuItem[]): readonly MenuItem[] =>
  items.map((item, index) => (index === 0 ? { ...item, separatorBefore: false } : item));

export const entryMenu = (context: EntryMenuContext, actions: EntryMenuActions): readonly MenuItem[] => {
  const { entry, dir, readOnly, changeable } = context;
  if (context.directoriesOnly)
    return tidy([
      ...(readOnly ? [] : [{ label: "New folder", run: () => actions.create(dir, "directory") }]),
      ...(entry === null ? [] : [{ label: "Copy path", run: () => actions.copyPath(entry) }]),
      ...(entry === null ? [] : hostEntries(context.hostItems)),
    ]);
  const items: MenuItem[] = [];
  if (!readOnly) {
    items.push({ label: "New file", run: () => actions.create(dir, "file") });
    items.push({ label: "New folder", run: () => actions.create(dir, "directory") });
    for (const template of context.templates)
      items.push({ label: `New ${template.label}`, run: () => actions.create(dir, "file", template) });
  }
  if (entry !== null) {
    if (!readOnly)
      items.push(
        {
          label: "Rename",
          hint: "F2",
          run: () => actions.rename(entry),
          disabled: !changeable,
          separatorBefore: true,
        },
        { label: "Move to…", run: () => actions.move(entry), disabled: !changeable },
      );
    items.push({ label: "Copy", hint: chord("C"), run: () => actions.clip(entry, "copy") });
    if (!readOnly)
      items.push({
        label: "Cut",
        hint: chord("X"),
        run: () => actions.clip(entry, "cut"),
        disabled: !changeable,
      });
  }
  if (!readOnly)
    items.push({
      label: "Paste",
      hint: chord("V"),
      run: () => actions.paste(dir),
      disabled: !context.canPaste,
      separatorBefore: entry === null,
    });
  if (entry !== null) {
    items.push({ label: "Copy path", run: () => actions.copyPath(entry), separatorBefore: true });
    if (!readOnly)
      items.push({
        label: "Delete",
        hint: "Del",
        run: () => actions.remove(entry),
        disabled: !changeable,
        separatorBefore: true,
      });
    items.push(...hostEntries(context.hostItems));
  }
  return tidy(items);
};
