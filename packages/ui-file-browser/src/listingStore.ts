/**
 * What the browser knows of one provider's folders, outside React: each folder's listing, the
 * reads on their way, and the one failure to report. The tree says which folders it wants; the
 * store reads them, keeps what it read, and tells its subscribers when that changes.
 *
 * A folder is in one of three states:
 *
 *   reading     its first read is on its way; nothing to show yet
 *   listed      its entries are known
 *   refreshing  its entries are known, and a new read is on its way
 *
 * The rules, each one a lesson from the browser's reviews:
 *
 * - A folder the tree opens is read; one opened again is read anew while its old listing shows.
 * - A folder folded during its first read stops reading and is dropped. A folded folder that is
 *   listed keeps its listing (the filter searches it), and a refresh of it runs to its end:
 *   stopping it would leave the old listing, a ghost, for the filter.
 * - `reload` reads every wanted and every listed folder again, wanted or not, first reads
 *   included: an operation can change a folded one as much as an open one, and a read that began
 *   before the change may answer without it. Given which folders may have changed, only those.
 * - A wanted folder that cannot be read is listed as empty, and is the failure to report; a
 *   success, a fold or a `forget` clears that. A folded folder whose refresh fails is dropped.
 * - Each read carries a token: only a folder's latest read may answer, so a late answer (its
 *   interruption still on its way) changes nothing.
 * - Subscribers hear only of a change: a fold, a refresh that starts, or one that finds what was
 *   listed tells no one.
 * - `forget` drops a folder and everything below it, reads and wants included: it was moved or
 *   deleted, so nothing reads it again until the tree wants it anew.
 * - A read that dies (a provider that throws) fails as a refusal would; one interrupted from
 *   outside drops a first read and leaves a refresh listed.
 */
import { Effect, Fiber } from "effect";
import { isWithin } from "./paths.ts";
import { causeMessage } from "./failure.ts";
import type { FileEntry, FileProvider } from "./provider.ts";
import { sortEntries, type Listings } from "./treeModel.ts";

export type ListingSnapshot = {
  readonly listings: Listings;
  /** A wanted folder that could not be read the last time it was, and why. */
  readonly failure: { readonly dir: string; readonly message: string } | null;
};

export type ListingStore = {
  /** The folders the tree shows now (its top and the open folders under it). */
  readonly want: (dirs: readonly string[]) => void;
  /** Read every wanted and listed folder again (those `stale` names, when given), keeping what
   * shows until the answers come. */
  readonly reload: (stale?: ReadonlySet<string>) => void;
  /** Drop a folder and everything below it: it was deleted or moved. */
  readonly forget: (path: string) => void;
  readonly snapshot: () => ListingSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Interrupt every read. The store stays usable: the next `want` reads what was lost. */
  readonly stop: () => void;
};

type Folder =
  | { readonly state: "reading"; readonly token: number }
  | { readonly state: "listed"; readonly entries: readonly FileEntry[] }
  | { readonly state: "refreshing"; readonly entries: readonly FileEntry[]; readonly token: number };

const sameEntries = (a: readonly FileEntry[], b: readonly FileEntry[]): boolean =>
  a.length === b.length &&
  a.every((entry, index) => {
    const other = b[index];
    return entry.path === other?.path && entry.name === other.name && entry.kind === other.kind;
  });

export const listingStore = (provider: FileProvider): ListingStore => {
  const folders = new Map<string, Folder>();
  /** The fiber of each read still on its way. */
  const fibers = new Map<string, Fiber.Fiber<void>>();
  let wanted: ReadonlySet<string> = new Set();
  let failure: ListingSnapshot["failure"] = null;
  let tokens = 0;
  const listeners = new Set<() => void>();
  let snapshot: ListingSnapshot = { listings: new Map(), failure: null };

  /** A new snapshot for the subscribers, when what they see differs from the last one. */
  const changed = (): void => {
    const listings = new Map<string, readonly FileEntry[]>();
    for (const [dir, folder] of folders) if (folder.state !== "reading") listings.set(dir, folder.entries);
    const same =
      failure === snapshot.failure &&
      listings.size === snapshot.listings.size &&
      [...listings].every(([dir, entries]) => snapshot.listings.get(dir) === entries);
    if (same) return;
    snapshot = { listings, failure };
    for (const listener of [...listeners]) listener();
  };

  const interrupt = (dir: string): void => {
    const fiber = fibers.get(dir);
    if (fiber === undefined) return;
    fibers.delete(dir);
    Effect.runFork(Fiber.interrupt(fiber));
  };

  /** Stop a folder's read: a first read takes the folder with it, a refresh leaves it listed. */
  const stopReading = (dir: string): void => {
    const folder = folders.get(dir);
    if (folder?.state === "reading") folders.delete(dir);
    else if (folder?.state === "refreshing") folders.set(dir, { state: "listed", entries: folder.entries });
    interrupt(dir);
  };

  const answer = (dir: string, token: number, outcome: Folder | "drop", failed?: string): void => {
    const folder = folders.get(dir);
    if (folder === undefined || folder.state === "listed" || folder.token !== token) return;
    fibers.delete(dir);
    if (outcome === "drop") folders.delete(dir);
    // A refresh that finds what was listed keeps the listing it had: nothing to tell.
    else if (
      folder.state === "refreshing" &&
      outcome.state === "listed" &&
      sameEntries(folder.entries, outcome.entries)
    )
      folders.set(dir, { state: "listed", entries: folder.entries });
    else folders.set(dir, outcome);
    if (failed !== undefined) failure = { dir, message: failed };
    else if (failure?.dir === dir) failure = null;
    changed();
  };

  const read = (dir: string): void => {
    const token = ++tokens;
    const before = folders.get(dir);
    folders.set(
      dir,
      before === undefined || before.state === "reading"
        ? { state: "reading", token }
        : { state: "refreshing", entries: before.entries, token },
    );
    // The folder holds the new token before the old read hears of its interruption.
    interrupt(dir);
    const fiber = Effect.runFork(
      provider.list(dir).pipe(
        Effect.matchCause({
          onSuccess: (entries) => answer(dir, token, { state: "listed", entries: sortEntries(entries) }),
          onFailure: (cause) => {
            const message = causeMessage(cause);
            if (message === null) {
              const folder = folders.get(dir);
              answer(
                dir,
                token,
                folder?.state === "refreshing" ? { state: "listed", entries: folder.entries } : "drop",
              );
            } else if (wanted.has(dir)) answer(dir, token, { state: "listed", entries: [] }, message);
            else answer(dir, token, "drop");
          },
        }),
      ),
    );
    // A provider that answers at once (memory) has finished before `runFork` returns.
    if (fiber.pollUnsafe() === undefined) fibers.set(dir, fiber);
  };

  return {
    want: (dirs) => {
      const before = wanted;
      wanted = new Set(dirs);
      for (const [dir, folder] of [...folders])
        if (!wanted.has(dir) && folder.state === "reading") stopReading(dir);
      for (const dir of wanted) {
        const folder = folders.get(dir);
        const readingNow = folder !== undefined && folder.state !== "listed";
        if (folder === undefined || (!before.has(dir) && !readingNow)) read(dir);
      }
      if (failure !== null && !wanted.has(failure.dir)) failure = null;
      changed();
    },
    reload: (stale) => {
      for (const dir of new Set([...wanted, ...folders.keys()])) if (stale?.has(dir) !== false) read(dir);
      changed();
    },
    forget: (path) => {
      if (path === "") return;
      wanted = new Set([...wanted].filter((dir) => !isWithin(dir, path)));
      for (const dir of [...folders.keys()])
        if (isWithin(dir, path)) {
          folders.delete(dir);
          interrupt(dir);
        }
      if (failure !== null && isWithin(failure.dir, path)) failure = null;
      changed();
    },
    snapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop: () => {
      for (const dir of [...folders.keys()]) stopReading(dir);
      wanted = new Set();
      changed();
    },
  };
};
