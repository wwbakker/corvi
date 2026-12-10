/**
 * What a file tree lists: which folders are open, remembered with the change, and the entries of
 * each, read the first time it opens and again when the files may have changed. The file being
 * looked at is revealed: the folders it is in open.
 */
import { useEffect, useRef, useState } from "react";
import { TreeListingSchema, type TreeEntry } from "@corvi/contracts/integrations/review";
import { changeKey, useChangeWireClient, useSource } from "../../app-root/sources/sources.ts";
import { documentKey, openFoldersOf, seeOpenFolders } from "../../app-root/remember.ts";
import { foldersOf, goneWith, movedPath } from "./treePaths.ts";

export type TreeListingState = {
  /** The open folders, by their path; "" is the tree itself. */
  readonly open: ReadonlySet<string>;
  /** Folder → its entries; a folder whose listing has not come yet is not in it. */
  readonly levels: Readonly<Record<string, readonly TreeEntry[]>>;
  /** Why the last read failed, until one succeeds. */
  readonly error: string | null;
  /** Open a folder, or fold it with everything inside it. */
  readonly toggle: (dir: string) => void;
  /** A folder was made: it opens, with the folders it is in. */
  readonly folderCreated: (path: string) => void;
  /** A folder moved: what was open inside it is open where it is now. */
  readonly folderMoved: (from: string, to: string) => void;
  /** A folder was deleted: it and what was open inside it are no longer read. */
  readonly folderRemoved: (path: string) => void;
};

export const useTreeListing = ({
  changeId,
  workspace,
  repo,
  generation,
  selected,
}: {
  readonly changeId: string;
  readonly workspace: string | undefined;
  /** The repository, as the change names it; undefined for the change's own folder. */
  readonly repo: string | undefined;
  /** The open folders are read again whenever this changes: the caller moves it when the files may
   * have changed, after a create, a rename or a delete included. */
  readonly generation: string;
  /** The file to reveal, when the one being looked at is in this tree. */
  readonly selected: string | null;
}): TreeListingState => {
  const wire = useChangeWireClient();
  // Remembered under the change's source as well as its id, the key `forgetChange` drops.
  const memory = documentKey(`tree:${repo ?? ""}`, changeKey(useSource(), changeId));
  const [open, setOpen] = useState<ReadonlySet<string>>(() => openFoldersOf(memory));
  const [levels, setLevels] = useState<Readonly<Record<string, readonly TreeEntry[]>>>({});
  const [error, setError] = useState<string | null>(null);
  // The open folders as they are now, for a caller that answers later than the render it is from: a
  // folder toggled while a create or a rename was on its way stays as the user left it.
  const latest = useRef(open);

  const show = (next: ReadonlySet<string>): void => {
    latest.current = next;
    setOpen(next);
    seeOpenFolders(memory, next);
  };

  const query = (dir: string): string =>
    `/ext/review/changes/${changeId}/tree?dir=${encodeURIComponent(dir)}` +
    (repo === undefined ? "" : `&path=${encodeURIComponent(repo)}`) +
    (workspace ? `&workspace=${encodeURIComponent(workspace)}` : "");

  // A folder is read the first time it opens, and every open folder is read again when the
  // generation moves: a folder read once and never again would miss the file an agent just made.
  // Which folders this generation has asked for is kept apart from what has arrived, so opening
  // one folder does not read all the others again.
  const asked = useRef<{ generation: string; wire: typeof wire; folders: Set<string> }>({
    generation,
    wire,
    folders: new Set(),
  });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // JSON rather than a join: the tree itself is the folder "", which a join cannot tell from none.
  const openKey = JSON.stringify([...open].sort());
  useEffect(() => {
    // A new generation, or another server behind the same change: every open folder is asked again,
    // and what the old round still has in flight is ignored when it lands.
    if (asked.current.generation !== generation || asked.current.wire !== wire) {
      asked.current = { generation, wire, folders: new Set() };
    }
    const round = asked.current;
    for (const dir of open) {
      if (round.folders.has(dir)) continue;
      round.folders.add(dir);
      wire
        .request("GET", query(dir), TreeListingSchema)
        .then((listing) => {
          if (!mounted.current || asked.current !== round) return;
          setError(null);
          setLevels((all) => ({ ...all, [dir]: listing.entries }));
        })
        .catch((e: Error) => {
          // Asked again next time: a failure is not an answer.
          round.folders.delete(dir);
          if (mounted.current && asked.current === round) setError(e.message);
        });
    }
  }, [openKey, generation, wire]);

  // A file opened from quick open, made, or renamed is shown where it is: its folders open.
  useEffect(() => {
    if (selected === null) return;
    const missing = foldersOf(selected).filter((dir) => !latest.current.has(dir));
    if (missing.length > 0) show(new Set([...latest.current, ...missing]));
  }, [selected]);

  const toggle = (dir: string): void => {
    const next = new Set(latest.current);
    if (next.has(dir)) {
      // Folding a folder folds what is inside it too, so opening it again starts tidy — and reads
      // it again, since what was in it may have changed while it was shut.
      for (const path of next)
        if (path === dir || path.startsWith(`${dir}/`) || dir === "") {
          next.delete(path);
          asked.current.folders.delete(path);
        }
    } else next.add(dir);
    show(next);
  };

  const folderCreated = (path: string): void => show(new Set([...latest.current, ...foldersOf(path), path]));

  /** Drop the entries of a folder that is not there any more, and of the folders inside it. */
  const forgetLevels = (gone: string): void =>
    setLevels((all) => Object.fromEntries(Object.entries(all).filter(([dir]) => !goneWith(dir, gone))));

  const folderMoved = (from: string, to: string): void => {
    // The open folders inside it are open where they are now, and the folder itself is shown.
    show(new Set([...[...latest.current].map((dir) => movedPath(dir, from, to)), ...foldersOf(to)]));
    forgetLevels(from);
  };

  const folderRemoved = (path: string): void => {
    show(new Set([...latest.current].filter((dir) => !goneWith(dir, path))));
    forgetLevels(path);
  };

  return { open, levels, error, toggle, folderCreated, folderMoved, folderRemoved };
};
