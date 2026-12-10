import { type JSX, useEffect, useState } from "react";
import { changeKey, useChangeWireClient, useSource } from "../../app-root/sources/sources.ts";
import { Schema } from "effect";
import type { Change } from "../../domain/change.ts";
import { repoPathsOf } from "../../domain/change.ts";
import { CommitDialog } from "./CommitDialog.tsx";
import { ShelveDialog } from "./ShelveDialog.tsx";
import { ApplyShelfResultSchema, ShelfListSchema, type ShelfDto } from "@corvi/contracts/shelves";
import {
  CommitResultSchema,
  LocalStatusSchema,
  type FilePlaced,
  type LocalStatus,
} from "@corvi/contracts/integrations/review";
import { FileRow, applied } from "./LocalRows.tsx";
import { FileTree } from "./FileTree.tsx";
import { FocusPane, fingerprintOf, type Focus } from "./FocusPane.tsx";
import { QuickOpenDialog } from "./QuickOpenDialog.tsx";
import { reviewUrl } from "./reviewUrl.ts";
import { ShelvesList } from "./ShelvesList.tsx";
import { goneWith, movedPath } from "./treePaths.ts";

/** The letter a file's row and its place in the tree carry: what happened to it in the working
 * tree, else in the index. */
export const letterOf = (file: LocalStatus["files"][number]): string =>
  file.untracked ? "?" : file.worktree !== "." ? file.worktree : file.index;

/** The transport: the page's classified `ClientError`, with this extension's own DTOs. */
const commitResultsSchema = Schema.mutable(Schema.Array(CommitResultSchema));

/** How a repository is doing: what is uncommitted in it, and what is committed but only here. */
export const summarise = (status?: LocalStatus): { text: string; state: string } => {
  if (!status) return { text: "…", state: "none" };
  if (status.error) return { text: status.error, state: "error" };
  const n = status.files.length;
  const parts: string[] = [];
  if (n > 0) parts.push(`${n} change${n === 1 ? "" : "s"}`);
  // Committed but nowhere else: worth saying even when the working tree is clean, because a
  // clean repository with unpushed commits looks finished and is not.
  if (status.unpushed > 0) parts.push(`${status.unpushed} unpushed`);
  return parts.length === 0 ? { text: "clean", state: "ok" } : { text: parts.join(", "), state: "pending" };
};

/**
 * Uncommitted work across the change: every repository in one list on the left, the diff of the
 * selected file on the right — an IDE's local-changes window, for a unit of work that spans
 * repositories rather than for one checkout. It is the change's file browser too: a repository's
 * heading shows everything uncommitted in it at once, and its Files tree opens any file of the
 * checkout — an image as the image, a text file in the source editor.
 *
 * A repository with nothing uncommitted still gets its heading, because "nothing here" is an
 * answer: a change where one repository is clean and another is not is the normal case, and the
 * absence should be visible rather than inferred from a missing row.
 *
 * This is the review extension's change tab; the change it is about and its workspace arrive
 * through the tab contract.
 */
export function LocalPane({ change, workspace }: { change: Change; workspace?: string }): JSX.Element {
  const wire = useChangeWireClient();
  // The tab stays mounted when the page moves to another change, so what is shown and what is
  // remembered are keyed by which change, on which server, this is.
  const source = useSource();
  const thisChange = changeKey(source, change.id);
  const changeId = change.id;
  const repos = repoPathsOf(change);
  // What people write anyway, so it is there to edit rather than to type.
  const suggestion = change.title ? `${changeId} ${change.title}` : changeId;

  const [statuses, setStatuses] = useState<Record<string, LocalStatus>>({});
  const [focus, setFocus] = useState<Focus | null>(null);
  const selected = focus?.kind === "diff" ? focus.selection : null;
  const viewing = focus?.kind === "shelf" ? focus.id : null;
  const [error, setError] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // Each poll's count: the change folder's tree reads its open folders again on it, since no git
  // status says when a file there came or went.
  const [polls, setPolls] = useState(0);
  // Moves when something was made, renamed or deleted from here: the trees read their open folders again at
  // once, since nothing else tells them before git's status or a poll does.
  const [placements, setPlacements] = useState(0);
  const [quickOpen, setQuickOpen] = useState(false);
  // The work put aside, and what is being done with it: which repository the shelve dialog is
  // for, and which shelf is being applied or deleted.
  const [shelves, setShelves] = useState<readonly ShelfDto[]>([]);
  const [shelving, setShelving] = useState<string | null>(null);
  const [busyShelf, setBusyShelf] = useState<string | null>(null);
  // A finished change's shelves are a record: listed, not applied or deleted.
  const finished = Boolean(change.completedAt);

  useEffect(() => {
    let alive = true;
    const load = (): Promise<(false | void)[]> => {
      setPolls((n) => n + 1);
      return Promise.all([
        wire
          .request("GET", reviewUrl(`/ext/review/changes/${changeId}/shelves`, workspace), ShelfListSchema)
          .then((next) => alive && setShelves(next))
          .catch((e: Error) => alive && setError(e.message)),
        ...repos.map((repo) =>
          wire
            .request(
              "GET",
              reviewUrl(`/ext/review/changes/${changeId}/local?path=${encodeURIComponent(repo)}`, workspace),
              LocalStatusSchema,
            )
            .then((next) => alive && setStatuses((all) => ({ ...all, [repo]: next })))
            .catch((e: Error) => alive && setError(e.message)),
        ),
      ]);
    };
    void load();
    // You edit in the terminal or an IDE while this is open; the list has to keep up, and `git
    // status` costs about five milliseconds.
    const timer = setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [changeId, repos.join("|"), reload, workspace, wire]);

  // Another change: nothing of the last one's stays on show.
  useEffect(() => {
    setFocus(null);
    setStatuses({});
  }, [thisChange]);

  const fingerprint = (repo: string): string => fingerprintOf(statuses[repo]);

  /** Something was made or moved in a root: a file is shown, the trees and statuses read again,
   * and what the tree will not show — git lists neither ignored paths nor empty folders — said. */
  const placedIn = (
    repo: string | undefined,
    placed: FilePlaced,
    kind: "file" | "folder" | "moved",
  ): void => {
    if (kind === "file") setFocus({ kind: "file", repo, file: placed.file });
    setPlacements((n) => n + 1);
    setReload((n) => n + 1);
    setError(null);
    if (placed.ignored) setNotice(`${placed.file}: git ignores it there, so the tree does not list it`);
    else if (kind === "folder" && repo !== undefined) {
      setNotice(`${placed.file}/ is made: git lists a folder once there is a file in it`);
    } else setNotice(null);
  };

  /** A folder moved: a file shown from inside it is followed to where it is now. */
  const folderRenamed = (repo: string | undefined, from: string, to: string, placed: FilePlaced): void => {
    setFocus((now) =>
      now?.kind === "file" && now.repo === repo ? { ...now, file: movedPath(now.file, from, to) } : now,
    );
    placedIn(repo, placed, "moved");
  };

  /** A file or folder is gone: what was shown of it is too, and the trees and statuses are read
   * again. */
  const deletedIn = (repo: string | undefined, gone: string): void => {
    setFocus((now) => {
      const shown = now?.kind === "file" ? now : now?.kind === "diff" ? now.selection : null;
      return shown !== null && shown.repo === repo && goneWith(shown.file, gone) ? null : now;
    });
    setPlacements((n) => n + 1);
    setReload((n) => n + 1);
    setError(null);
    setNotice(`${gone} is deleted`);
  };

  const applyShelf = (shelf: ShelfDto): void => {
    setBusyShelf(shelf.id);
    setError(null);
    setNotice(null);
    wire
      .request(
        "POST",
        reviewUrl(`/ext/review/changes/${changeId}/shelves/apply`, workspace),
        ApplyShelfResultSchema,
        {
          body: { shelf: shelf.id },
        },
      )
      .then((outcome) => {
        const said = applied(shelf, outcome);
        if (said.error) setError(said.text);
        else setNotice(said.text);
        if (outcome._tag === "Applied" && viewing === shelf.id) setFocus(null);
        setReload((n) => n + 1);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusyShelf(null));
  };

  const deleteShelf = (shelf: ShelfDto): void => {
    setBusyShelf(shelf.id);
    setError(null);
    wire
      .request(
        "DELETE",
        reviewUrl(`/ext/review/changes/${changeId}/shelves?shelf=${encodeURIComponent(shelf.id)}`, workspace),
        Schema.Struct({}),
      )
      .then(() => {
        if (viewing === shelf.id) setFocus(null);
        setReload((n) => n + 1);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusyShelf(null));
  };

  // Only repositories with something in them: a clean one has nothing to offer the dialog.
  const candidates = repos
    .map((repo) => statuses[repo])
    .filter((s): s is LocalStatus => Boolean(s) && s!.files.length > 0)
    .map((s) => ({ repo: s.repo, name: s.name, files: s.files }));

  // Repositories with commits the remote has not got. A branch that was never pushed counts
  // every commit it has, which is what makes the first push offer itself.
  const behind = repos
    .map((repo) => statuses[repo])
    .filter((s): s is LocalStatus => Boolean(s) && s!.unpushed > 0);
  const unpushed = behind.reduce((n, s) => n + s.unpushed, 0);

  const push = (): void => {
    setPushing(true);
    setError(null);
    setNotice(null);
    wire
      .request("POST", reviewUrl(`/ext/review/changes/${changeId}/push`, workspace), commitResultsSchema, {
        body: { repos: behind.map((s) => s.repo) },
      })
      .then((results) => {
        const failed = results.filter((r) => !r.ok);
        // The failures are the news; the successes are visible in the counts going away.
        if (failed.length > 0) setError(failed.map((r) => `${r.name}: ${r.error}`).join(" · "));
        else setNotice(`pushed ${unpushed} commit${unpushed === 1 ? "" : "s"}`);
        setReload((n) => n + 1);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setPushing(false));
  };

  return (
    <div className="local">
      <div className="files">
        {error && <div className="error-banner">{error}</div>}
        {notice && <div className="notice">{notice}</div>}
        <div className="toolbar">
          <button
            className="create"
            disabled={candidates.length === 0}
            title={candidates.length === 0 ? "nothing to commit" : "commit across the change"}
            onClick={() => setCommitting(true)}
          >
            Commit…
          </button>
          <button
            type="button"
            title="find a file of the change by part of its name"
            onClick={() => setQuickOpen(true)}
          >
            Go to file…
          </button>
          {/* Only when there is something to push: a button that does nothing is a question you
              have to answer every time you look at it. */}
          {unpushed > 0 && (
            <button
              disabled={pushing}
              title={behind.map((s) => `${s.name}: ${s.unpushed}`).join(", ")}
              onClick={push}
            >
              {pushing ? "Pushing…" : `Push ${unpushed}`}
            </button>
          )}
        </div>
        {quickOpen && (
          <QuickOpenDialog
            changeId={changeId}
            workspace={workspace}
            repos={repos}
            onPick={(repo, file) => setFocus({ kind: "file", repo, file })}
            onClose={() => setQuickOpen(false)}
          />
        )}
        <CommitDialog
          changeId={changeId}
          workspace={workspace}
          open={committing}
          candidates={candidates}
          suggestion={suggestion}
          onClose={() => setCommitting(false)}
          onCommitted={() => {
            // The file it was showing may be gone now.
            setFocus((now) => (now?.kind === "diff" ? null : now));
            setReload((n) => n + 1);
          }}
        />
        <ShelveDialog
          changeId={changeId}
          workspace={workspace}
          repository={shelving}
          onClose={() => setShelving(null)}
          onShelved={(result) => {
            // The file it was showing is shelved now.
            setFocus((now) => (now?.kind === "diff" ? null : now));
            if (result._tag === "Shelved") {
              const count = result.shelf.files.length;
              setNotice(
                `${result.shelf.repository}: ${count} file${count === 1 ? "" : "s"} shelved as "${result.shelf.name}"`,
              );
            } else setNotice("nothing uncommitted to shelve");
            setReload((n) => n + 1);
          }}
        />
        {/* The change's own folder — its plan, its workflow, its record — above its repositories:
            the checkouts inside it are browsed under their repositories, through git. */}
        <div className="group change-folder">
          <div className="heading">
            <h4>Change folder</h4>
          </div>
          <FileTree
            key={thisChange}
            changeId={changeId}
            workspace={workspace}
            repo={undefined}
            changed={new Map()}
            generation={`${polls}#${placements}`}
            selected={focus?.kind === "file" && focus.repo === undefined ? focus.file : null}
            canEdit={!finished}
            onOpen={(file) => setFocus({ kind: "file", repo: undefined, file })}
            onCreated={(placed, kind) => placedIn(undefined, placed, kind)}
            onFolderRenamed={(from, to, placed) => folderRenamed(undefined, from, to, placed)}
            onFolderDeleted={(folder) => deletedIn(undefined, folder)}
          />
        </div>
        {repos.map((repo) => {
          const status = statuses[repo];
          const { text, state } = summarise(status);
          // Staged first, then the rest: that is the order they will be committed in, and a
          // file that is in both appears in both, which is what git means by both.
          const rows = [
            ...(status?.files ?? []).filter((f) => f.staged).map((f) => ({ file: f, staged: true })),
            ...(status?.files ?? [])
              .filter((f) => f.unstaged || f.untracked)
              .map((f) => ({ file: f, staged: false })),
          ];
          return (
            <div key={repo} className="group">
              <div className="heading">
                <h4>
                  <button
                    type="button"
                    className={
                      focus?.kind === "repository" && focus.repo === repo ? "repo-name selected" : "repo-name"
                    }
                    title="everything uncommitted in this repository"
                    onClick={() => setFocus({ kind: "repository", repo })}
                  >
                    {repo.split("/").pop()}
                  </button>
                </h4>
                {!finished && (status?.files.length ?? 0) > 0 && (
                  <button
                    type="button"
                    className="shelve"
                    title="put the uncommitted work aside and leave the checkout clean"
                    onClick={() => setShelving(repo.split("/").pop() ?? repo)}
                  >
                    Shelve…
                  </button>
                )}
              </div>
              <p className="state">
                <span className={`dot ${state}`} />
                {text}
              </p>
              {rows.map(({ file, staged }) => (
                <FileRow
                  key={`${staged ? "s" : "u"}:${file.path}`}
                  file={file}
                  staged={staged}
                  selected={
                    selected?.repo === repo && selected.file === file.path && selected.staged === staged
                  }
                  onSelect={() =>
                    setFocus({
                      kind: "diff",
                      selection: { repo, file: file.path, staged, untracked: file.untracked },
                    })
                  }
                />
              ))}
              <FileTree
                key={`${thisChange}\n${repo}`}
                changeId={changeId}
                workspace={workspace}
                repo={repo}
                changed={new Map((status?.files ?? []).map((f) => [f.path, letterOf(f)]))}
                generation={`${fingerprint(repo)}#${placements}`}
                selected={focus?.kind === "file" && focus.repo === repo ? focus.file : null}
                canEdit={!finished}
                onOpen={(file) => setFocus({ kind: "file", repo, file })}
                onCreated={(placed, kind) => placedIn(repo, placed, kind)}
                onFolderRenamed={(from, to, placed) => folderRenamed(repo, from, to, placed)}
                onFolderDeleted={(folder) => deletedIn(repo, folder)}
              />
            </div>
          );
        })}
        <ShelvesList
          shelves={shelves}
          viewing={viewing}
          finished={finished}
          busy={busyShelf !== null}
          onView={(shelf) => setFocus({ kind: "shelf", id: shelf.id })}
          onApply={applyShelf}
          onDelete={deleteShelf}
        />
      </div>
      <FocusPane
        focus={focus}
        statuses={statuses}
        changeId={changeId}
        workspace={workspace}
        changeKey={thisChange}
        finished={finished}
        onError={setError}
        onRenamed={(repo, placed) => placedIn(repo, placed, "file")}
        onDeleted={deletedIn}
      />
    </div>
  );
}
