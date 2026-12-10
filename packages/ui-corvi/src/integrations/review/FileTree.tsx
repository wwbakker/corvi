/**
 * One repository's files in the local-changes pane — or, without a repository, the change's own
 * folder: the checkout (or the folder) as a tree, folded until it is
 * opened, each folder read the first time it opens. What git ignores is not in it — the server
 * lists what git would show someone browsing the checkout. A new file is made from its Files row.
 * Only the rendering is here: `useTreeListing` reads the folders, `usePathNaming` makes and moves,
 * and `DeleteDialog` asks and deletes.
 */
import { type JSX, useState } from "react";
import type { FilePlaced } from "@corvi/contracts/integrations/review";
import { ChevronDownIcon } from "../../app-root/ui/icons.tsx";
import { DeleteDialog } from "./DeleteDialog.tsx";
import { NameField } from "./NameField.tsx";
import { newFileStart, usePathNaming } from "./usePathNaming.ts";
import { useTreeListing } from "./useTreeListing.ts";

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
  canEdit,
  onOpen,
  onCreated,
  onFolderRenamed,
  onFolderDeleted,
}: {
  changeId: string;
  workspace?: string;
  /** The repository, as the change names it; undefined for the change's own folder. */
  repo: string | undefined;
  /** Path → git's letter, for the files that have uncommitted changes. */
  changed: ReadonlyMap<string, string>;
  /** Changes whenever the repository's status does, and after `onCreated`, `onFolderRenamed` and
   * `onFolderDeleted`: files may have come or gone, so the open folders are read again. */
  generation: string;
  /** The file the pane is showing, when it is one of this repository's: the tree opens the
   * folders it is in, so a file opened from elsewhere is found where it is. */
  selected: string | null;
  /** Whether New file, New folder, and a folder's Rename and Delete are offered: not in a finished
   * change. */
  canEdit: boolean;
  onOpen: (file: string) => void;
  /** A file or folder was made: the pane opens a file, and says what git ignores. */
  onCreated: (placed: FilePlaced, kind: "file" | "folder") => void;
  /** A folder moved: the pane follows a file it was showing from inside it. */
  onFolderRenamed: (from: string, to: string, placed: FilePlaced) => void;
  /** A folder was deleted: the pane leaves a file it was showing from inside it. */
  onFolderDeleted: (folder: string) => void;
}): JSX.Element {
  const listing = useTreeListing({ changeId, workspace, repo, generation, selected });
  const { open, levels, error, toggle } = listing;
  const { naming, setNaming, create, renameFolder } = usePathNaming({
    changeId,
    workspace,
    repo,
    listing,
    onCreated,
    onFolderRenamed,
  });
  /** The folder the delete dialog is asking about. */
  const [deleting, setDeleting] = useState<string | null>(null);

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
              {canEdit && (
                <>
                  <button
                    type="button"
                    className="tree-action"
                    aria-label={`Rename ${entry.path}`}
                    title="rename or move this folder"
                    onClick={() => setNaming({ kind: "rename", folder: entry.path })}
                  >
                    Rename…
                  </button>
                  <button
                    type="button"
                    className="tree-action"
                    aria-label={`Delete ${entry.path}`}
                    title="delete this folder and what is in it"
                    onClick={() => setDeleting(entry.path)}
                  >
                    Delete…
                  </button>
                </>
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
        {canEdit && (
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
      {deleting !== null && (
        <DeleteDialog
          changeId={changeId}
          workspace={workspace}
          repo={repo}
          file={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setDeleting(null);
            listing.folderRemoved(deleting);
            onFolderDeleted(deleting);
          }}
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
