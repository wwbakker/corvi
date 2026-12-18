/**
 * A view's listings: the store of one provider's folders (`listingStore.ts`), told which folders
 * the tree wants and when the host's files may have changed, and read through
 * `useSyncExternalStore`.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { listingStore, type ListingSnapshot } from "./listingStore.ts";
import type { FileProvider } from "./provider.ts";
import type { Generation } from "./types.ts";

export type ListingsState = ListingSnapshot & {
  /** Read every listed folder again, keeping what shows until the answers come. */
  readonly reload: () => void;
  /** Drop what is known of a folder and everything below it: it was deleted or moved. */
  readonly forget: (path: string) => void;
};

/** One store per mount: a view is remounted for a new root or provider, so `provider` does not
 * change under it. */
export const useListings = (
  provider: FileProvider,
  wanted: readonly string[],
  /** Changes when the host says the files may have changed: of every folder, or of each. */
  generation: Generation | undefined,
): ListingsState => {
  const [store] = useState(() => listingStore(provider));
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot);

  // `wantedKey` stands for `wanted`, whose array is new on every render. The cleanup stops the
  // store's reads; a remount (React's strict mode runs one) wants the folders again.
  const wantedKey = wanted.join("\0");
  const wantedNow = useRef(wanted);
  wantedNow.current = wanted;
  useEffect(() => {
    store.want(wantedNow.current);
  }, [store, wantedKey]);
  useEffect(() => () => store.stop(), [store]);

  // A new generation from the host: what was read of those folders may have changed. Compared after
  // every render, since a host's function is a new one each time and says nothing by itself.
  const seen = useRef<ReadonlyMap<string, string | number | undefined>>(new Map());
  useEffect(() => {
    const now = new Map(
      [...wantedNow.current, ...snapshot.listings.keys()].map((dir) => [
        dir,
        typeof generation === "function" ? generation(dir) : generation,
      ]),
    );
    const stale = new Set(
      [...now.keys()].filter((dir) => seen.current.has(dir) && seen.current.get(dir) !== now.get(dir)),
    );
    seen.current = now;
    if (stale.size > 0) store.reload(stale);
  });

  const reload = useCallback(() => store.reload(), [store]);
  return { ...snapshot, reload, forget: store.forget };
};
