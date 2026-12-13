/**
 * The directories the tree shows, read from the provider: one fiber per directory being read,
 * interrupted when the directory closes before its first answer, the root changes or the browser
 * goes away. Each read
 * also carries a token, and only the latest read of a directory may write its answer, so a late
 * answer (one whose interruption is still on its way) never lands in a tree that no longer asks
 * for it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Effect, Fiber } from "effect";
import { errorMessage, type FileEntry, type FileProvider } from "./provider.ts";
import { isWithin } from "./paths.ts";
import { sortEntries, type Listings } from "./treeModel.ts";

export type ListingsState = {
  readonly listings: Listings;
  /** A directory that could not be read the last time it was, and why. */
  readonly failure: { readonly dir: string; readonly message: string } | null;
  /** Read the wanted directories again, keeping what is on screen until the answers come. */
  readonly reload: () => void;
  /** Drop what is known of a directory and everything below it: it was deleted or moved. */
  readonly forget: (path: string) => void;
};

export const useListings = (
  provider: FileProvider,
  /** Changes when the root does: everything read so far is dropped. */
  rootKey: string,
  wanted: readonly string[],
  /** Changes when the host says the files may have changed. */
  generation: string | number | undefined,
): ListingsState => {
  const [listings, setListings] = useState<ReadonlyMap<string, readonly FileEntry[]>>(() => new Map());
  const [failure, setFailure] = useState<ListingsState["failure"]>(null);
  // A new root (or provider) shows nothing of the old one's, from its first render: the listings
  // are dropped while rendering, so the old rows never paint under the new root.
  const [listingsOf, setListingsOf] = useState({ provider, rootKey });
  if (listingsOf.provider !== provider || listingsOf.rootKey !== rootKey) {
    setListingsOf({ provider, rootKey });
    setListings(new Map());
    setFailure(null);
  }
  /** The fiber reading each directory, while it reads. Owned by this hook. */
  const reading = useRef(new Map<string, Fiber.Fiber<void>>());
  /** The token of each directory's latest read: an answer with another token is dropped. */
  const latest = useRef(new Map<string, number>());
  const tokens = useRef(0);
  /** The directories with an answer on screen, mirrored for the effects that decide what to read. */
  const answered = useRef(new Set<string>());
  /** The directories wanted at the last look, so a folder opened again is read again. */
  const wantedBefore = useRef<ReadonlySet<string>>(new Set());
  /** The latest wanted directories, for a reload. */
  const wantedNow = useRef(wanted);
  wantedNow.current = wanted;
  const wantedKey = wanted.join("\0");

  const stop = (dir: string): void => {
    latest.current.delete(dir);
    const running = reading.current.get(dir);
    if (running === undefined) return;
    reading.current.delete(dir);
    Effect.runFork(Fiber.interrupt(running));
  };

  const read = useCallback(
    (dir: string): void => {
      stop(dir);
      const token = ++tokens.current;
      latest.current.set(dir, token);
      const current = (): boolean => latest.current.get(dir) === token;
      const answer = (entries: readonly FileEntry[]): void => {
        answered.current.add(dir);
        setListings((before) => new Map(before).set(dir, entries));
      };
      const fiber = Effect.runFork(
        provider.list(dir).pipe(
          Effect.match({
            onSuccess: (entries) => {
              if (!current()) return;
              answer(sortEntries(entries));
              setFailure((before) => (before?.dir === dir ? null : before));
            },
            // An unreadable directory shows as empty, and the browser says why.
            onFailure: (error) => {
              if (!current()) return;
              // A folded folder read again only to keep the filter's cache true: one that can no
              // longer be read is dropped from it, not reported.
              if (!wantedNow.current.includes(dir)) {
                answered.current.delete(dir);
                setListings((before) => {
                  const next = new Map(before);
                  next.delete(dir);
                  return next;
                });
                return;
              }
              answer([]);
              setFailure({ dir, message: errorMessage(error) });
            },
          }),
        ),
      );
      // A provider that answers at once (memory) has finished before `runFork` returns: only a
      // fiber still running is one to interrupt.
      if (fiber.pollUnsafe() !== undefined) return;
      reading.current.set(dir, fiber);
      fiber.addObserver(() => {
        if (reading.current.get(dir) === fiber) reading.current.delete(dir);
      });
    },
    [provider],
  );

  // A new root (or provider) starts from nothing, and interrupts what the old one was reading.
  useEffect(() => {
    answered.current = new Set();
    wantedBefore.current = new Set();
    return () => {
      for (const dir of [...reading.current.keys()]) stop(dir);
      latest.current.clear();
    };
  }, [provider, rootKey]);

  // Read each directory that has just become wanted. One no longer wanted keeps what it last
  // listed: the filter searches what was loaded, and a folder opened again shows that at once
  // while it is read anew. A first read of one folded before it answered stops; a refresh of
  // one already listed runs on, since its old listing is what the filter would otherwise show.
  // `wantedKey` stands for `wanted`, whose array is new on every render.
  useEffect(() => {
    const want = new Set(wantedNow.current);
    for (const dir of [...reading.current.keys()])
      if (!want.has(dir) && !answered.current.has(dir)) stop(dir);
    // A folder opened again is read anew; one never answered is read unless its read is running.
    for (const dir of want)
      if (!wantedBefore.current.has(dir) || (!answered.current.has(dir) && !reading.current.has(dir)))
        read(dir);
    wantedBefore.current = want;
    // A folder that could not be read and is no longer wanted (folded, or above the new top) is
    // no longer the browser's to report.
    setFailure((before) => (before !== null && !want.has(before.dir) ? null : before));
  }, [wantedKey, read, rootKey]);

  // A new generation, or a reload: read everything wanted again, and every folded folder the
  // filter searches, which an operation may have changed as much as an open one. The first run
  // is the mount,
  // which the effect above has covered; the cleanup resets that, so a remount (React's strict
  // mode runs one) is a mount again.
  const [round, setRound] = useState(0);
  const mounted = useRef(false);
  const readNow = useRef(read);
  readNow.current = read;
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    for (const dir of new Set([...wantedNow.current, ...answered.current])) readNow.current(dir);
  }, [generation, round]);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const reload = useCallback(() => setRound((n) => n + 1), []);
  const forget = useCallback((path: string) => {
    const gone = (dir: string): boolean => path !== "" && isWithin(dir, path);
    for (const dir of [...reading.current.keys()]) if (gone(dir)) stop(dir);
    for (const dir of [...answered.current]) if (gone(dir)) answered.current.delete(dir);
    setListings((before) => new Map([...before].filter(([dir]) => !gone(dir))));
    setFailure((before) => (before !== null && gone(before.dir) ? null : before));
  }, []);
  return { listings, failure, reload, forget };
};
