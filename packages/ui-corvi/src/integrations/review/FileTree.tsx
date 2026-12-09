/**
 * One repository's files in the local-changes pane — or, without a repository, the change's own
 * folder: the checkout (or the folder) as a tree, folded until it is
 * opened, each folder read the first time it opens. What git ignores is not in it — the server
 * lists what git would show someone browsing the checkout. A new file is made from its Files row.
 */
import { type JSX, useEffect, useRef, useState } from "react";
import {
  FilePlacedSchema,
  TreeListingSchema,
  type FilePlaced,
  type TreeEntry,
} from "@corvi/contracts/integrations/review";
import { changeKey, useChangeWireClient, useSource } from "../../app-root/sources/sources.ts";
import { documentKey, openFoldersOf, seeOpenFolders } from "../../app-root/remember.ts";
import { ChevronDownIcon } from "../../app-root/ui/icons.tsx";
import { NameField } from "./NameField.tsx";
import { reviewUrl } from "./reviewUrl.ts";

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

/** The folders a file is in, outermost first, the root ("") included. */
export const foldersOf = (file: string): string[] => {
  const parts = file.split("/").slice(0, -1);
  return ["", ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))];
};

/** Where a path is after the folder `from` moved to `to`: itself when it was not in it. */
export const movedPath = (path: string, from: string, to: string): string =>
  path === from ? to : path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path;

/** Where a new file's name starts out: the folder of the file being looked at, ready to type into. */
export const newFileStart = (selected: string | null): string =>
  selected !== null && selected.includes("/") ? `${selected.slice(0, selected.lastIndexOf("/"))}/` : "";

export function FileTree({
  changeId,
  workspace,
  repo,
  changed,
  generation,
  selected,
  canCreate,
  onOpen,
  onCreated,
  onFolderRenamed,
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
  /** The file the pane is showing, when it is one of this repository's: the tree opens the
   * folders it is in, so a file opened from elsewhere is found where it is. */
  selected: string | null;
  /** Whether New file, New folder and a folder's Rename are offered: not in a finished change. */
  canCreate: boolean;
  onOpen: (file: string) => void;
  /** A file or folder was made: the pane opens a file, and says what git ignores. */
  onCreated: (placed: FilePlaced, kind: "file" | "folder") => void;
  /** A folder moved: the pane follows a file it was showing from inside it. */
  onFolderRenamed: (from: string, to: string, placed: FilePlaced) => void;
}): JSX.Element {
  const wire = useChangeWireClient();
  // Remembered under the change's source as well as its id, the key `forgetChange` drops.
  const memory = documentKey(`tree:${repo ?? ""}`, changeKey(useSource(), changeId));
  const [open, setOpen] = useState<ReadonlySet<string>>(() => openFoldersOf(memory));
  const [levels, setLevels] = useState<Readonly<Record<string, readonly TreeEntry[]>>>({});
  const [error, setError] = useState<string | null>(null);
  // Moves when this tree itself changed a folder, which no generation will say until the next poll.
  const [rereads, setRereads] = useState(0);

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
  }, [openKey, generation, wire, rereads]);

  // A file opened from quick open, made, or renamed is shown where it is: its folders open.
  useEffect(() => {
    if (selected === null) return;
    const missing = foldersOf(selected).filter((dir) => !open.has(dir));
    if (missing.length === 0) return;
    const next = new Set([...open, ...missing]);
    setOpen(next);
    seeOpenFolders(memory, next);
  }, [selected]);

  // What is being named: a new file or folder (with where it starts), a folder being renamed, or
  // nothing. One at a time, so one field is open.
  type Naming =
    | { readonly kind: "file" | "folder"; readonly start: string }
    | { readonly kind: "rename"; readonly folder: string };
  const [naming, setNaming] = useState<Naming | null>(null);

  /** A folder this tree changed is read again, with every folder above it. */
  const reread = (paths: readonly string[]): void => {
    for (const path of paths) for (const dir of [...foldersOf(path), path]) asked.current.folders.delete(dir);
    setRereads((n) => n + 1);
  };

  const create = (kind: "file" | "folder", file: string): Promise<void> =>
    wire
      .request("POST", reviewUrl(`/ext/review/changes/${changeId}/file`, workspace), FilePlacedSchema, {
        body: { ...(repo === undefined ? {} : { path: repo }), file, ...(kind === "folder" ? { kind } : {}) },
      })
      .then((placed) => {
        if (!mounted.current) return;
        // An empty folder is not in git's list, so in a checkout the next thing is a file in it.
        setNaming(
          kind === "folder" && repo !== undefined ? { kind: "file", start: `${placed.file}/` } : null,
        );
        reread([placed.file]);
        if (kind === "folder") {
          const next = new Set([...open, ...foldersOf(placed.file), placed.file]);
          setOpen(next);
          seeOpenFolders(memory, next);
        }
        onCreated(placed, kind);
      });

  const renameFolder = (from: string, to: string, git: boolean): Promise<void> =>
    wire
      .request(
        "POST",
        reviewUrl(`/ext/review/changes/${changeId}/file/rename`, workspace),
        FilePlacedSchema,
        {
          body: { ...(repo === undefined ? {} : { path: repo }), from, to, ...(git ? { git } : {}) },
        },
      )
      .then((placed) => {
        if (!mounted.current) return;
        setNaming(null);
        // The open folders inside it are open where they are now, and the folder itself is shown.
        const next = new Set([
          ...[...open].map((dir) => movedPath(dir, from, placed.file)),
          ...foldersOf(placed.file),
        ]);
        setOpen(next);
        seeOpenFolders(memory, next);
        setLevels((all) => {
          const rest: Record<string, readonly TreeEntry[]> = {};
          for (const [dir, entries] of Object.entries(all))
            if (movedPath(dir, from, "") === dir) rest[dir] = entries;
          return rest;
        });
        reread([from, placed.file]);
        onFolderRenamed(from, placed.file, placed);
      });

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
        const renaming = naming?.kind === "rename" && naming.folder === entry.path;
        return [
          renaming ? (
            <div key={entry.path} className="tree-line" style={indent}>
              <NameField
                label={`New path for ${entry.path}`}
                initial={entry.path}
                action="Rename"
                selectName
                offerGit={repo !== undefined}
                onSubmit={async (to, git) => {
                  if (to === entry.path) setNaming(null);
                  else await renameFolder(entry.path, to, git);
                }}
                onCancel={() => setNaming(null)}
              />
            </div>
          ) : (
            <div key={entry.path} className="tree-line">
              <button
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
              </button>
              {canCreate && (
                <button
                  type="button"
                  className="tree-action"
                  aria-label={`Rename ${entry.path}`}
                  title="rename or move this folder"
                  onClick={() => setNaming({ kind: "rename", folder: entry.path })}
                >
                  Rename…
                </button>
              )}
            </div>
          ),
          ...(isOpen ? childRows(entry.path, depth + 1) : []),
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

  /** An open folder's rows, or what stands in for them: its listing may still be on the way, and
   * a folder git lists has something in it, but the change folder's may be empty. */
  const childRows = (dir: string, depth: number): JSX.Element[] => {
    const level = levels[dir];
    if (level !== undefined && level.length > 0) return rows(dir, depth);
    return [
      <p key={`${dir}/…`} className="hint" style={{ paddingLeft: `${6 + depth * 14 + 13}px` }}>
        {level === undefined ? "loading…" : "empty"}
      </p>,
    ];
  };

  const where = repo === undefined ? "the change folder" : "the checkout";
  const treeOpen = open.has("");
  return (
    <div className="tree">
      <div className="tree-head">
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
        {canCreate && (
          <>
            <button
              type="button"
              className="tree-new"
              title={`make a new file in ${where}`}
              onClick={() => setNaming({ kind: "file", start: newFileStart(selected) })}
            >
              New file…
            </button>
            <button
              type="button"
              className="tree-new"
              title={`make a new folder in ${where}`}
              onClick={() => setNaming({ kind: "folder", start: newFileStart(selected) })}
            >
              New folder…
            </button>
          </>
        )}
      </div>
      {naming !== null && naming.kind !== "rename" && (
        <NameField
          key={naming.kind}
          label={naming.kind === "file" ? "New file's path" : "New folder's path"}
          initial={naming.start}
          action="Create"
          onSubmit={(path) => create(naming.kind, path)}
          onCancel={() => setNaming(null)}
        />
      )}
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
