/**
 * A row's context menu, the menu of several selected rows, or the folder's when it is opened on
 * no row: the browser's own entries, then the host's. Rename takes one row only. A read-only root offers nothing that changes it; a picker (directories-only)
 * offers only a new folder, the path and the host's entries — it chooses a folder, it does not
 * manage files.
 */
import type { MenuItem } from "./Menu.tsx";
import type { Clip } from "./operations.ts";
import type { EntryKind, FileEntry } from "./provider.ts";
import { chord } from "./Toolbar.tsx";
import type { FileTemplate, HostMenuItem } from "./types.ts";

export type EntryMenuContext = {
  /** The rows acted on, in row order; none for the folder the tree starts from. */
  readonly entries: readonly FileEntry[];
  /** The folder a new entry or a paste goes into. */
  readonly dir: string;
  /** The whole root is read-only: nothing that changes it is offered at all. */
  readonly readOnly: boolean;
  /** Nothing may be made in `dir` (the root is read-only, or the host closed the folder): no New
   * entries; Paste is there, disabled through `canPaste`. */
  readonly closed: boolean;
  readonly directoriesOnly: boolean;
  /** Every row may be renamed, moved, cut and deleted (none locked by the host, as disabled or
   * read-only, itself or through its folder): otherwise those are there, disabled. */
  readonly changeable: boolean;
  /** Every row may be copied (none fixed by the host): otherwise Copy is there, disabled. */
  readonly copyable: boolean;
  readonly canPaste: boolean;
  readonly templates: readonly FileTemplate[];
  readonly hostItems: readonly HostMenuItem[];
};

export type EntryMenuActions = {
  readonly create: (dir: string, kind: EntryKind, template?: FileTemplate) => void;
  readonly rename: (entry: FileEntry) => void;
  readonly move: (entries: readonly FileEntry[]) => void;
  readonly clip: (entries: readonly FileEntry[], mode: Clip["mode"]) => void;
  readonly paste: (dir: string) => void;
  readonly copyPath: (entries: readonly FileEntry[]) => void;
  readonly remove: (entries: readonly FileEntry[]) => void;
};

/** The host's entries after the browser's, set apart by a line. */
const hostEntries = (items: readonly HostMenuItem[]): readonly MenuItem[] =>
  items.map((item, index) => ({ ...item, separatorBefore: index === 0 || item.separatorBefore }));

/** No line above the first entry. */
const tidy = (items: readonly MenuItem[]): readonly MenuItem[] =>
  items.map((item, index) => (index === 0 ? { ...item, separatorBefore: false } : item));

export const entryMenu = (context: EntryMenuContext, actions: EntryMenuActions): readonly MenuItem[] => {
  const { entries, dir, readOnly, closed, changeable } = context;
  const some = entries.length > 0;
  const one = entries.length === 1 ? entries[0] : undefined;
  if (context.directoriesOnly)
    return tidy([
      ...(closed ? [] : [{ label: "New folder", run: () => actions.create(dir, "directory") }]),
      ...(some ? [{ label: "Copy path", run: () => actions.copyPath(entries) }] : []),
      ...(some ? hostEntries(context.hostItems) : []),
    ]);
  const items: MenuItem[] = [];
  if (!closed) {
    items.push({ label: "New file", run: () => actions.create(dir, "file") });
    items.push({ label: "New folder", run: () => actions.create(dir, "directory") });
    for (const template of context.templates)
      items.push({ label: `New ${template.label}`, run: () => actions.create(dir, "file", template) });
  }
  if (some) {
    if (!readOnly)
      items.push(
        {
          label: "Rename",
          hint: "F2",
          run: () => {
            if (one !== undefined) actions.rename(one);
          },
          disabled: !changeable || one === undefined,
          separatorBefore: true,
        },
        { label: "Move to…", run: () => actions.move(entries), disabled: !changeable },
      );
    items.push({
      label: "Copy",
      hint: chord("C"),
      run: () => actions.clip(entries, "copy"),
      disabled: !context.copyable,
    });
    if (!readOnly)
      items.push({
        label: "Cut",
        hint: chord("X"),
        run: () => actions.clip(entries, "cut"),
        disabled: !changeable,
      });
  }
  if (!readOnly)
    items.push({
      label: "Paste",
      hint: chord("V"),
      run: () => actions.paste(dir),
      disabled: !context.canPaste,
      separatorBefore: !some,
    });
  if (some) {
    items.push({ label: "Copy path", run: () => actions.copyPath(entries), separatorBefore: true });
    if (!readOnly)
      items.push({
        label: "Delete",
        hint: "Del",
        run: () => actions.remove(entries),
        disabled: !changeable,
        separatorBefore: true,
      });
    items.push(...hostEntries(context.hostItems));
  }
  return tidy(items);
};
