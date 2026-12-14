/**
 * The tree as rows: which entries show, at what depth, from the listings that have arrived, the
 * folders that are open and the filter. Pure, so the keyboard's moves are tested without a page.
 */
import type { FileEntry } from "./provider.ts";
import { parentOf } from "./paths.ts";

/** Each listed directory's entries, sorted. A directory with no entry here has not arrived yet. */
export type Listings = ReadonlyMap<string, readonly FileEntry[]>;

export type Row =
  | {
      readonly type: "entry";
      readonly entry: FileEntry;
      readonly depth: number;
      /** For a directory: whether its children show. */
      readonly expanded: boolean;
      /** Shown open only because the filter found something in it: it was not opened, so there
       * is nothing to fold. */
      readonly filterOpened: boolean;
      /** The filter matched this row's own name (not only something below it). */
      readonly match: boolean;
    }
  /** What stands in for an open directory's children: still loading, or nothing in it. */
  | {
      readonly type: "placeholder";
      readonly dir: string;
      readonly depth: number;
      readonly state: "loading" | "empty";
    };

/** Directories first, then by name as a person reads numbers (`file2` before `file10`). */
export const sortEntries = (entries: readonly FileEntry[]): readonly FileEntry[] =>
  [...entries].sort((a, b) =>
    a.kind === b.kind
      ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
      : a.kind === "directory"
        ? -1
        : 1,
  );

export type RowOptions = {
  /** The directory the tree starts from: the address bar's folder. */
  readonly top: string;
  readonly expanded: ReadonlySet<string>;
  /** Narrows to what matches and the directories leading to it; `""` shows everything. */
  readonly filter: string;
  /** Leaves files out: the pickers' mode. */
  readonly directoriesOnly: boolean;
};

/**
 * The rows on screen. With a filter, a row shows when its name matches or something loaded below
 * it does, and a directory leading to a match shows open whether or not it was opened: the filter
 * searches what has been loaded, never more.
 */
export const visibleRows = (listings: Listings, options: RowOptions): readonly Row[] => {
  const needle = options.filter.trim().toLowerCase();
  const matches = (entry: FileEntry): boolean => needle !== "" && entry.name.toLowerCase().includes(needle);
  const childrenOf = (dir: string): readonly FileEntry[] | undefined => {
    const entries = listings.get(dir);
    return entries === undefined || !options.directoriesOnly
      ? entries
      : entries.filter((e) => e.kind === "directory");
  };
  /** Whether a directory's loaded subtree holds a match, kept so each directory is searched once. */
  const holds = new Map<string, boolean>();
  const holdsMatch = (dir: string): boolean => {
    const known = holds.get(dir);
    if (known !== undefined) return known;
    const found = (childrenOf(dir) ?? []).some(
      (entry) => matches(entry) || (entry.kind === "directory" && holdsMatch(entry.path)),
    );
    holds.set(dir, found);
    return found;
  };

  const rows: Row[] = [];
  const walk = (dir: string, depth: number): void => {
    const entries = childrenOf(dir);
    if (entries === undefined) {
      rows.push({ type: "placeholder", dir, depth, state: "loading" });
      return;
    }
    let shown = 0;
    for (const entry of entries) {
      const directory = entry.kind === "directory";
      const leads = directory && needle !== "" && holdsMatch(entry.path);
      if (needle !== "" && !matches(entry) && !leads) continue;
      shown++;
      const opened = directory && options.expanded.has(entry.path);
      const expanded = opened || leads;
      rows.push({
        type: "entry",
        entry,
        depth,
        expanded,
        filterOpened: expanded && !opened,
        match: matches(entry),
      });
      if (expanded) walk(entry.path, depth + 1);
    }
    if (shown === 0 && needle === "") rows.push({ type: "placeholder", dir, depth, state: "empty" });
  };
  walk(options.top, 0);
  return rows;
};

/** The entry rows only: the ones a cursor can be on. */
const entryRows = (rows: readonly Row[]): readonly Extract<Row, { type: "entry" }>[] =>
  rows.filter((row): row is Extract<Row, { type: "entry" }> => row.type === "entry");

/** What a cursor key asks of the tree: where the cursor goes, and a directory to open or fold. */
export type CursorMove = {
  readonly cursor: string | null;
  readonly expand?: string;
  readonly collapse?: string;
};

export type CursorKey = "up" | "down" | "home" | "end" | "left" | "right";

/** Move the cursor as a tree does. Left folds an open directory or goes to the parent; right opens
 * a shut directory or goes to its first child. With no cursor yet, any key lands on the first row. */
export const moveCursor = (rows: readonly Row[], cursor: string | null, key: CursorKey): CursorMove => {
  const entries = entryRows(rows);
  if (entries.length === 0) return { cursor: null };
  const index = entries.findIndex((row) => row.entry.path === cursor);
  if (index < 0) return { cursor: entries[key === "end" ? entries.length - 1 : 0]!.entry.path };
  const row = entries[index]!;
  switch (key) {
    case "up":
      return { cursor: entries[Math.max(0, index - 1)]!.entry.path };
    case "down":
      return { cursor: entries[Math.min(entries.length - 1, index + 1)]!.entry.path };
    case "home":
      return { cursor: entries[0]!.entry.path };
    case "end":
      return { cursor: entries[entries.length - 1]!.entry.path };
    case "left": {
      if (row.entry.kind === "directory" && row.expanded && !row.filterOpened)
        return { cursor: row.entry.path, collapse: row.entry.path };
      const parent = parentOf(row.entry.path);
      const parentRow = entries.find((candidate) => candidate.entry.path === parent);
      return { cursor: parentRow === undefined ? row.entry.path : parent };
    }
    case "right": {
      if (row.entry.kind !== "directory") return { cursor: row.entry.path };
      if (!row.expanded) return { cursor: row.entry.path, expand: row.entry.path };
      const next = entries[index + 1];
      return { cursor: next !== undefined && next.depth > row.depth ? next.entry.path : row.entry.path };
    }
  }
};

/**
 * Typeahead: the next row whose name starts with what was typed, case ignored. A single letter
 * moves on from the cursor, so pressing it again cycles through the rows that start with it; a
 * longer prefix stays on the cursor while it still matches.
 */
export const typeahead = (rows: readonly Row[], cursor: string | null, typed: string): string | null => {
  const entries = entryRows(rows);
  if (entries.length === 0 || typed === "") return cursor;
  const prefix = typed.toLowerCase();
  const at = entries.findIndex((row) => row.entry.path === cursor);
  const start = Math.max(0, at);
  // With no cursor the search starts at the first row itself; with one, a single letter moves on.
  const offset = typed.length === 1 && at >= 0 ? 1 : 0;
  for (let step = 0; step < entries.length; step++) {
    const row = entries[(start + offset + step) % entries.length]!;
    if (row.entry.name.toLowerCase().startsWith(prefix)) return row.entry.path;
  }
  return cursor;
};
