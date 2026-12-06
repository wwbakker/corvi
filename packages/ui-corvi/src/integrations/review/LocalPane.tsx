import { type JSX, useEffect, useState } from "react";
import { ClientError } from "@corvi/client";
import { changeKey, useChangeWireClient, useSource } from "../../app-root/sources/sources.ts";
import { Schema } from "effect";
import { TextSchema } from "@corvi/contracts/api";
import type { Change } from "../../domain/change.ts";
import { repoPathsOf } from "../../domain/change.ts";
import { CommitDialog } from "./CommitDialog.tsx";
import { ShelveDialog, sizeOf } from "./ShelveDialog.tsx";
import { ApplyShelfResultSchema, ShelfListSchema, type ShelfDto } from "@corvi/contracts/shelves";
import {
  CommitResultSchema,
  LocalStatusSchema,
  type LocalStatus,
  type Selection,
} from "@corvi/contracts/integrations/review";
import { Diff, FileRow, applied } from "./LocalRows.tsx";
import { FileTree } from "./FileTree.tsx";
import { FileViewer } from "./FileViewer.tsx";

/** What the right-hand pane is showing: one file's diff, a whole repository's, a file of a
 * checkout as it is, or a shelf's patch. One of them at a time, so picking one is leaving the
 * others. */
export type Focus =
  | { readonly kind: "diff"; readonly selection: Selection }
  | { readonly kind: "repository"; readonly repo: string }
  /** A file of a repository's checkout, or — with no repository — of the change's own folder. */
  | { readonly kind: "file"; readonly repo: string | undefined; readonly file: string }
  | { readonly kind: "shelf"; readonly id: string };

/** Whether a file of the change folder is the store's own record — `change.json` and the other
 * JSON at its top — which the server refuses to write, so the editor does not offer to. */
export const isStoreRecord = (file: string): boolean =>
  !file.includes("/") && file.toLowerCase().endsWith(".json");

/** The letter a file's row and its place in the tree carry: what happened to it in the working
 * tree, else in the index. */
export const letterOf = (file: LocalStatus["files"][number]): string =>
  file.untracked ? "?" : file.worktree !== "." ? file.worktree : file.index;

/** How many diffs a repository's heading asks for at once: the page shares its few connections
 * to the server with the event stream and the terminals. */
const REPOSITORY_DIFF_BATCH = 4;

/** Every item's answer, in order, asking for at most `size` at a time. */
export const inBatches = async <A, B>(
  items: readonly A[],
  size: number,
  work: (item: A) => Promise<B>,
): Promise<B[]> => {
  const answers: B[] = [];
  for (let start = 0; start < items.length; start += size) {
    answers.push(...(await Promise.all(items.slice(start, start + size).map(work))));
  }
  return answers;
};

/** The transport: the page's classified `ClientError`, with this extension's own DTOs. */
const commitResultsSchema = Schema.mutable(Schema.Array(CommitResultSchema));

/** The extension's routes live under its own namespace, and the request names the workspace the
 * change belongs to, so the server's git calls inherit the right environment. */
const url = (path: string, workspace?: string): string =>
  workspace ? `${path}${path.includes("?") ? "&" : "?"}workspace=${encodeURIComponent(workspace)}` : path;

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
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // Each poll's count: the change folder's tree reads its open folders again on it, since no git
  // status says when a file there came or went.
  const [polls, setPolls] = useState(0);
  // The work put aside, and what is being done with it: which repository the shelve dialog is
  // for, which shelf the diff pane shows, and which one is one click from being deleted.
  const [shelves, setShelves] = useState<readonly ShelfDto[]>([]);
  const [shelving, setShelving] = useState<string | null>(null);
  const [patch, setPatch] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busyShelf, setBusyShelf] = useState<string | null>(null);
  // A finished change's shelves are a record: listed, not applied or deleted.
  const finished = Boolean(change.completedAt);

  useEffect(() => {
    let alive = true;
    const load = (): Promise<(false | void)[]> => {
      setPolls((n) => n + 1);
      return Promise.all([
        wire
          .request("GET", url(`/ext/review/changes/${changeId}/shelves`, workspace), ShelfListSchema)
          .then((next) => alive && setShelves(next))
          .catch((e: Error) => alive && setError(e.message)),
        ...repos.map((repo) =>
          wire
            .request(
              "GET",
              url(`/ext/review/changes/${changeId}/local?path=${encodeURIComponent(repo)}`, workspace),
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

  // The diff follows the selection, and is re-read whenever the file changes underneath: the
  // point of the pane is watching your own edits appear.
  const fingerprintOf = (repo: string): string =>
    (statuses[repo]?.files ?? []).map((f) => `${f.path}${f.index}${f.worktree}`).join("|");
  const focusedRepo =
    focus?.kind === "diff" ? focus.selection.repo : focus?.kind === "repository" ? focus.repo : null;
  const fingerprint = focusedRepo ? fingerprintOf(focusedRepo) : "";
  useEffect(() => {
    if (!selected) return setDiff(null);
    const query =
      `path=${encodeURIComponent(selected.repo)}&file=${encodeURIComponent(selected.file)}` +
      `&staged=${selected.staged ? 1 : 0}&untracked=${selected.untracked ? 1 : 0}`;
    wire
      .request("GET", url(`/ext/review/changes/${changeId}/local/diff?${query}`, workspace), TextSchema)
      .then((r) => setDiff(r.text ?? ""))
      .catch((e: Error) => setError(e.message));
  }, [
    changeId,
    selected?.repo,
    selected?.file,
    selected?.staged,
    selected?.untracked,
    fingerprint,
    workspace,
  ]);

  // A repository's heading shows all of it: every uncommitted file's diff, staged first, in the
  // order the list has them — the same diffs a click on each row would show, one after another.
  const [repoDiff, setRepoDiff] = useState<string | null>(null);
  const wholeRepo = focus?.kind === "repository" ? focus.repo : null;
  const wholeRepoRead = wholeRepo !== null && statuses[wholeRepo] !== undefined;
  useEffect(() => {
    setRepoDiff(null);
    const status = wholeRepo === null ? undefined : statuses[wholeRepo];
    if (wholeRepo === null || !status) return;
    let alive = true;
    const parts = [
      ...status.files.filter((f) => f.staged).map((f) => ({ file: f, staged: true })),
      ...status.files.filter((f) => f.unstaged || f.untracked).map((f) => ({ file: f, staged: false })),
    ];
    const diffOf = ({ file, staged }: (typeof parts)[number]): Promise<string> =>
      wire
        .request(
          "GET",
          url(
            `/ext/review/changes/${changeId}/local/diff?path=${encodeURIComponent(wholeRepo)}` +
              `&file=${encodeURIComponent(file.path)}&staged=${staged ? 1 : 0}&untracked=${file.untracked ? 1 : 0}`,
            workspace,
          ),
          TextSchema,
        )
        .then((r) => r.text ?? "")
        // A file that went between the status and its diff is simply not in this picture; any
        // other failure is said.
        .catch((e: unknown) => {
          if (e instanceof ClientError && e.status === 404) return "";
          throw e;
        });
    inBatches(parts, REPOSITORY_DIFF_BATCH, diffOf)
      .then((texts) => alive && setRepoDiff(texts.filter((text) => text.trim()).join("\n")))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [changeId, wholeRepo, wholeRepoRead, fingerprint, workspace, wire]);

  // The shelf the diff pane shows: its patch, read when it is picked.
  useEffect(() => {
    if (!viewing) return setPatch(null);
    setPatch(null);
    wire
      .request(
        "GET",
        url(`/ext/review/changes/${changeId}/shelves/patch?shelf=${encodeURIComponent(viewing)}`, workspace),
        TextSchema,
      )
      .then((r) => setPatch(r.text ?? ""))
      .catch((e: Error) => setError(e.message));
  }, [changeId, viewing, workspace]);

  const applyShelf = (shelf: ShelfDto): void => {
    setBusyShelf(shelf.id);
    setError(null);
    setNotice(null);
    wire
      .request(
        "POST",
        url(`/ext/review/changes/${changeId}/shelves/apply`, workspace),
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
        url(`/ext/review/changes/${changeId}/shelves?shelf=${encodeURIComponent(shelf.id)}`, workspace),
        Schema.Struct({}),
      )
      .then(() => {
        if (viewing === shelf.id) setFocus(null);
        setDeleting(null);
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
      .request("POST", url(`/ext/review/changes/${changeId}/push`, workspace), commitResultsSchema, {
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
            generation={String(polls)}
            selected={focus?.kind === "file" && focus.repo === undefined ? focus.file : null}
            onOpen={(file) => setFocus({ kind: "file", repo: undefined, file })}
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
                generation={fingerprintOf(repo)}
                selected={focus?.kind === "file" && focus.repo === repo ? focus.file : null}
                onOpen={(file) => setFocus({ kind: "file", repo, file })}
              />
            </div>
          );
        })}
        {shelves.length > 0 && (
          <div className="group shelves">
            <h4>Shelves</h4>
            {shelves.map((shelf) => (
              <div key={shelf.id} className={viewing === shelf.id ? "shelf selected" : "shelf"}>
                <button
                  type="button"
                  className="shelf-name"
                  title={shelf.files.map((file) => file.path).join("\n")}
                  onClick={() => setFocus({ kind: "shelf", id: shelf.id })}
                >
                  {shelf.name}
                </button>
                <span
                  className="shelf-meta"
                  title={`${shelf.reason === "cancel" ? "shelved by cancelling" : "shelved by hand"}, ${sizeOf(shelf.patchBytes)}`}
                >
                  {shelf.repository} · {shelf.files.length} file{shelf.files.length === 1 ? "" : "s"}
                </span>
                {!finished && (
                  <>
                    <button
                      type="button"
                      disabled={busyShelf !== null}
                      title="put this work back on the clean checkout"
                      onClick={() => applyShelf(shelf)}
                    >
                      Apply
                    </button>
                    {deleting === shelf.id ? (
                      <button
                        type="button"
                        className="danger"
                        disabled={busyShelf !== null}
                        title="the work on this shelf is gone for good"
                        onClick={() => deleteShelf(shelf)}
                      >
                        Delete for good
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyShelf !== null}
                        onClick={() => setDeleting(shelf.id)}
                      >
                        Delete
                      </button>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className={focus?.kind === "file" ? "diff-pane showing-file" : "diff-pane"}>
        {focus?.kind === "file" ? (
          <FileViewer
            key={`${thisChange}\n${focus.repo ?? ""}\n${focus.file}`}
            changeId={changeId}
            workspace={workspace}
            repo={focus.repo}
            file={focus.file}
            readOnly={finished || (focus.repo === undefined && isStoreRecord(focus.file))}
          />
        ) : focus?.kind === "repository" ? (
          repoDiff === null ? (
            <p className="hint">loading…</p>
          ) : statuses[focus.repo]?.error ? (
            <div className="error-banner">{statuses[focus.repo]?.error}</div>
          ) : (statuses[focus.repo]?.files.length ?? 0) === 0 ? (
            <p className="hint">nothing uncommitted in {focus.repo.split("/").pop()}</p>
          ) : repoDiff.trim() === "" ? (
            <p className="hint">no textual difference — binary files, or mode changes</p>
          ) : (
            <Diff text={repoDiff} />
          )
        ) : viewing ? (
          patch === null ? (
            <p className="hint">loading…</p>
          ) : (
            <Diff text={patch} />
          )
        ) : selected ? (
          diff === null ? (
            <p className="hint">loading…</p>
          ) : (
            <Diff text={diff} />
          )
        ) : (
          <p className="hint">
            select a file to see what changed in it, a repository for all of it, or open its Files to browse
            the checkout
          </p>
        )}
      </div>
    </div>
  );
}
