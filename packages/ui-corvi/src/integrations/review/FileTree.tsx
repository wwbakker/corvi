/**
 * One repository's files in the local-changes pane — or, without a repository, the change's own
 * folder: the checkout (or the folder) as a tree, folded until it is
 * opened, each folder read the first time it opens. What git ignores is not in it — the server
 * lists what git would show someone browsing the checkout.
 */
import { type JSX, useEffect, useRef, useState } from "react";
import { TreeListingSchema, type TreeEntry } from "@corvi/contracts/integrations/review";
import { changeKey, useChangeWireClient, useSource } from "../../app-root/sources/sources.ts";
import { documentKey, openFoldersOf, seeOpenFolders } from "../../app-root/remember.ts";
import { ChevronDownIcon } from "../../app-root/ui/icons.tsx";

/** A folder's fold mark: the menus' chevron, turned to point right while the folder is shut.
 * Hidden from assistive technology: the row's `aria-expanded` already says it. */
function Chevron({ open }: { open: boolean }): JSX.Element {
  return (
    <span className={open ? "chevron open" : "chevron"} aria-hidden="true">
      <ChevronDownIcon title="" />
    </span>
  );
}

/** The tone a changed file's letter is coloured with, as the changed-file rows colour it. */
const toneOf = (letter: string): string =>
  ({ A: "add", "?": "add", D: "del", R: "move", C: "move", U: "conflict" })[letter] ?? "mod";

/** Whether a folder has a changed file somewhere below it. */
export const holdsChange = (folder: string, changed: ReadonlyMap<string, string>): boolean => {
  for (const path of changed.keys()) if (path.startsWith(`${folder}/`)) return true;
  return false;
};

export function FileTree({
  changeId,
  workspace,
  repo,
  changed,
  generation,
  selected,
  onOpen,
}: {
  changeId: string;
  workspace?: string;
  /** The repository, as the change names it; undefined for the change's own folder. */
  repo: string | undefined;
  /** Path → git's letter, for the files that have uncommitted changes. */
  changed: ReadonlyMap<string, string>;
  /** Changes whenever the repository's status does: a new file may have appeared, so the open
   * folders are read again. */
  generation: string;
  /** The file the pane is showing, when it is one of this repository's. */
  selected: string | null;
  onOpen: (file: string) => void;
}): JSX.Element {
  const wire = useChangeWireClient();
  // Remembered under the change's source as well as its id, the key `forgetChange` drops.
  const memory = documentKey(`tree:${repo ?? ""}`, changeKey(useSource(), changeId));
  const [open, setOpen] = useState<ReadonlySet<string>>(() => openFoldersOf(memory));
  const [levels, setLevels] = useState<Readonly<Record<string, readonly TreeEntry[]>>>({});
  const [error, setError] = useState<string | null>(null);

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

  const toggle = (dir: string): void => {
    const next = new Set(open);
    if (next.has(dir)) {
      // Folding a folder folds what is inside it too, so opening it again starts tidy — and reads
      // it again, since what was in it may have changed while it was shut.
      for (const path of next)
        if (path === dir || path.startsWith(`${dir}/`) || dir === "") {
          next.delete(path);
          asked.current.folders.delete(path);
        }
    } else next.add(dir);
    setOpen(next);
    seeOpenFolders(memory, next);
  };

  const rows = (dir: string, depth: number): JSX.Element[] =>
    (levels[dir] ?? []).flatMap((entry) => {
      const indent = { paddingLeft: `${6 + depth * 14}px` };
      if (entry.kind === "directory") {
        const isOpen = open.has(entry.path);
        return [
          <button
            key={entry.path}
            type="button"
            className="file tree-row folder"
            style={indent}
            title={entry.path}
            aria-expanded={isOpen}
            onClick={() => toggle(entry.path)}
          >
            <Chevron open={isOpen} />
            <span className="name">{entry.name}</span>
            {holdsChange(entry.path, changed) && <span className="mark mod">•</span>}
          </button>,
          ...(isOpen ? rows(entry.path, depth + 1) : []),
        ];
      }
      const letter = changed.get(entry.path);
      return [
        <button
          key={entry.path}
          type="button"
          className={selected === entry.path ? "file tree-row selected" : "file tree-row"}
          style={indent}
          title={entry.path}
          onClick={() => onOpen(entry.path)}
        >
          <span className="chevron" aria-hidden="true" />
          <span className="name">{entry.name}</span>
          {letter && <span className={`mark ${toneOf(letter)}`}>{letter}</span>}
        </button>,
      ];
    });

  const treeOpen = open.has("");
  return (
    <div className="tree">
      <button
        type="button"
        className="tree-toggle"
        aria-expanded={treeOpen}
        title={
          repo === undefined
            ? treeOpen
              ? "fold the change folder"
              : "browse the change folder: its plan, its workflow, its record"
            : treeOpen
              ? "fold the checkout's files"
              : "browse the checkout's files"
        }
        onClick={() => toggle("")}
      >
        <Chevron open={treeOpen} /> Files
      </button>
      {error && <p className="state">{error}</p>}
      {treeOpen &&
        (levels[""] === undefined ? (
          <p className="hint">loading…</p>
        ) : levels[""].length === 0 ? (
          <p className="hint">no files</p>
        ) : (
          rows("", 0)
        ))}
    </div>
  );
}
