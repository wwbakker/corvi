/** A project's Files view: the file browser on its folder, and the file picked in it beside it, as a
 * change's Files tab has them. `PROJECT.md` is edited here and stays where it is: it is what makes the
 * folder a project. */
import { type CSSProperties, type JSX, useEffect, useMemo, useRef, useState } from "react";
import { Effect } from "effect";
import type { DeletionAssessment, FileRootRef } from "@corvi/contracts/files";
import { PROJECT_FILE, type ProjectDetailDto } from "@corvi/contracts/projects";
import type { FileEntry } from "@corvi/ui-file-browser/browser";

import { useLeaderGroup } from "../app-root/keyboard/leader.tsx";
import { documentKey, openFoldersOf, seeOpenFolders } from "../app-root/remember.ts";
import { changeKey, useChangeClient, useSource } from "../app-root/sources/sources.ts";
import { CollapseButton, CollapsedRail } from "../app-root/ui/CollapsiblePane.tsx";
import { ResizeHandle } from "../app-root/ui/ResizeEdge.tsx";
import { DeleteDialog } from "../file-browser/DeleteDialog.tsx";
import { FileBrowserPane } from "../file-browser/FileBrowserPane.tsx";
import { FileViewer } from "../file-browser/FileViewer.tsx";
import { useFileList } from "../file-browser/listEdge.ts";
import { serverProvider, type DeletionRevisions } from "../file-browser/serverProvider.ts";
import { goneWith, movedPath } from "../file-browser/treePaths.ts";
import { windowsKeyOf } from "./model.ts";

const LIST_NAME = "the file list";

/** The file each project's view showed last, for the session: the view is drawn anew when it is come
 * back to. */
const lastShown = new Map<string, string | null>();

/** The delete question that is open, and how the browser hears the answer. */
type Asking = { readonly entries: readonly FileEntry[]; readonly answer: (yes: boolean) => void };

export function ProjectFiles({ project }: { readonly project: ProjectDetailDto }): JSX.Element {
  const client = useChangeClient();
  const source = useSource();
  const { workspace, id } = project;
  const api = useMemo(() => client.files.within(workspace), [client, workspace]);
  const root: FileRootRef = useMemo(() => ({ _tag: "project", workspace, project: id }), [workspace, id]);
  const owner = changeKey(source, windowsKeyOf({ source, workspace }, id));

  const [shown, setShown] = useState<string | null>(() => lastShown.get(owner) ?? PROJECT_FILE);
  useEffect(() => void lastShown.set(owner, shown), [owner, shown]);
  const memory = documentKey("tree", owner);
  const [expanded, setExpanded] = useState(() => openFoldersOf(memory));
  // Moves when something was made or moved from here; an agent's writes show with the next commit.
  const [placements, setPlacements] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const revisions = useRef<DeletionRevisions>(new Map());

  const roots = useMemo(
    () => [
      {
        id: "project",
        label: "Project folder",
        readOnly: project.archived,
        provider: serverProvider(api, root, {
          revisions: revisions.current,
          onPlaced: ({ file, ignored }) =>
            setNotice(
              ignored === true ? `${file}: git ignores it there, so the tree does not list it` : null,
            ),
        }),
      },
    ],
    [api, root, project.archived],
  );
  const confirmDelete = (entries: readonly FileEntry[]): Effect.Effect<boolean> =>
    Effect.callback<boolean>((resume) => {
      // The dialog closes after a yes too: only the first answer is the one.
      let answered = false;
      setAsking({
        entries,
        answer: (yes) => {
          if (answered) return;
          answered = true;
          resume(Effect.succeed(yes));
        },
      });
      return Effect.sync(() => setAsking(null));
    });

  const body = useRef<HTMLDivElement>(null);
  const { edge, list } = useFileList(body);
  useLeaderGroup("project-files-list", "l", () => [{ kind: "target", element: list.button.current }]);

  return (
    <div
      className={list.collapsed ? "local collapsed" : "local"}
      ref={body}
      style={{ "--files-list-width": `${edge.width}px` } as CSSProperties}
    >
      {list.collapsed && (
        <>
          <CollapsedRail pane={list} name={LIST_NAME} />
          <div className="local-messages">{notice && <div className="notice">{notice}</div>}</div>
        </>
      )}
      {/* Hidden, not unmounted, so the tree comes back with its folders and filter as they were. */}
      <div className="files browsing" hidden={list.collapsed}>
        {!list.collapsed && notice && <div className="notice">{notice}</div>}
        <div className="change-files">
          <FileBrowserPane
            leaderGroup="project-files"
            leaderKey="k"
            label="The project's files"
            roots={roots}
            selected={shown}
            generation={`${placements}#${project.history.latest?.hash ?? ""}#${project.history.uncommitted}`}
            expanded={expanded}
            onExpandedChange={(open) => {
              seeOpenFolders(memory, open);
              setExpanded(open);
            }}
            onOpen={(entry) => {
              if (entry.kind === "file") setShown(entry.path);
            }}
            decorate={(entry) => (entry.path === PROJECT_FILE ? { fixed: true } : undefined)}
            confirmDelete={confirmDelete}
            onChanged={(change) => {
              setPlacements((n) => n + 1);
              if (change.type === "created" && change.kind === "file") setShown(change.path);
              if (change.type === "moved")
                setShown((now) =>
                  now !== null && goneWith(now, change.from) ? movedPath(now, change.from, change.to) : now,
                );
              if (change.type === "deleted")
                setShown((now) => (now !== null && goneWith(now, change.path) ? null : now));
            }}
          />
        </div>
        {!list.collapsed && <CollapseButton pane={list} name={LIST_NAME} />}
      </div>
      {!list.collapsed && <ResizeHandle edge={edge} label="Resize the file list" />}
      <div className={shown === null ? "diff-pane" : "diff-pane showing-file"}>
        {shown === null ? (
          <p className="hint">Pick a file to read or edit it.</p>
        ) : (
          <FileViewer
            key={shown}
            root={root}
            workspace={workspace}
            file={shown}
            readOnly={project.archived}
            fixed={shown === PROJECT_FILE}
            onRenamed={({ file }) => {
              setPlacements((n) => n + 1);
              setShown(file);
            }}
            onDeleted={() => {
              setPlacements((n) => n + 1);
              setShown(null);
            }}
            onOpen={setShown}
          />
        )}
      </div>
      {asking && (
        <DeleteDialog
          api={api}
          targets={asking.entries.map(({ path }) => ({ root, file: path, name: path }))}
          onClose={() => {
            asking.answer(false);
            setAsking(null);
          }}
          onConfirm={async (answers: readonly DeletionAssessment[]) => {
            asking.entries.forEach(({ path }, index) => {
              const answer = answers[index];
              if (answer !== undefined) revisions.current.set(path, answer.revision);
            });
            asking.answer(true);
          }}
        />
      )}
    </div>
  );
}
