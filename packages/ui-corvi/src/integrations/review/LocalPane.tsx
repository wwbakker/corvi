import {
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  changeKey,
  useChangeClient,
  useChangeWireClient,
  useSource,
} from "../../app-root/sources/sources.ts";
import { Schema } from "effect";
import type { Change } from "../../domain/change.ts";
import { repoPathsOf } from "../../domain/change.ts";
import { CommitDialog } from "./CommitDialog.tsx";
import { ShelveDialog } from "./ShelveDialog.tsx";
import { ApplyShelfResultSchema, ShelfListSchema, type ShelfDto } from "@corvi/contracts/shelves";
import {
  CommitResultSchema,
  LocalStatusSchema,
  type LocalStatus,
} from "@corvi/contracts/integrations/review";
import { type FilePlaced } from "@corvi/contracts/files";
import { FileRow, applied } from "./LocalRows.tsx";
import { ChangeFiles } from "./ChangeFiles.tsx";
import type { TreePlace } from "./changeTree.ts";
import { FocusPane, fingerprintOf, type Focus } from "./FocusPane.tsx";
import { QuickOpenDialog } from "./QuickOpenDialog.tsx";
import { reviewUrl } from "./reviewUrl.ts";
import { ShelvesList } from "./ShelvesList.tsx";
import { goneWith, movedPath } from "./treePaths.ts";
import { filesTabOf, seeFilesTab, type ListTab } from "./filesTabMemory.ts";
import { CollapseButton, CollapsedRail, useCollapsiblePane } from "../../app-root/ui/CollapsiblePane.tsx";
import { ResizeHandle, useResizeEdge } from "../../app-root/ui/ResizeEdge.tsx";
import { useLeaderGroup } from "../../app-root/keyboard/leader.tsx";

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

/** The list's width, one for every change, kept like the change panel's. */
const LIST_WIDTH_KEY = "corvi:files-list-width";
const LIST_DEFAULT = 340;
export const FILES_LIST_MIN = 220;

/** Whether the list is put away, one for every change too. */
const LIST_PANE_KEY = "corvi:files-list";
const LIST_NAME = "the file list";

/** What the viewer keeps beside a list dragged as wide as it goes. */
export const FILES_VIEWER_MIN = 280;

/** What the edge and the gaps beside it take: the stylesheet's `.local` columns. */
const EDGE = 10;

/** A list width that leaves the viewer its minimum in a tab `available` pixels wide, and is never
 * narrower than the list's own. */
export const clampListWidth = (width: number, available: number): number =>
  Math.max(FILES_LIST_MIN, Math.min(width, available - FILES_VIEWER_MIN - EDGE));

const LIST_TABS: readonly { readonly id: ListTab; readonly label: string }[] = [
  { id: "git", label: "Git" },
  { id: "files", label: "Files" },
];

/** What is remembered as shown, unless its repository has left the change since. */
const stillThere = (focus: Focus | null, repos: readonly string[]): Focus | null => {
  const repo =
    focus?.kind === "diff" ? focus.selection.repo : focus?.kind === "shelf" ? undefined : focus?.repo;
  return repo === undefined || repos.includes(repo) ? focus : null;
};

/** One change's tab: another change is another tab, which starts as that one was left. */
export function LocalPane(props: { change: Change; workspace?: string }): JSX.Element {
  const key = changeKey(useSource(), props.change.id);
  return <ChangeFilesTab key={key} {...props} thisChange={key} />;
}

/**
 * The change's Files tab. Its left side is one of two tabs: **Git**, the uncommitted work across the
 * change, every repository in one list — an IDE's local-changes window, for a unit of work that
 * spans repositories rather than for one checkout — and **Files**, the change's files as one tree.
 * The right side shows what was picked in either: a file's diff, everything uncommitted in a
 * repository, a shelf, or a file itself — an image as the image, a text file in the source editor.
 *
 * A repository with nothing uncommitted still gets its heading, because "nothing here" is an
 * answer: a change where one repository is clean and another is not is the normal case, and the
 * absence should be visible rather than inferred from a missing row.
 *
 * This is the review extension's change tab; the change it is about and its workspace arrive
 * through the tab contract.
 */
function ChangeFilesTab({
  change,
  workspace,
  thisChange,
}: {
  change: Change;
  workspace?: string;
  /** Which change, on which server, this is: what is remembered is kept under it. */
  thisChange: string;
}): JSX.Element {
  const wire = useChangeWireClient();
  const client = useChangeClient();
  const api = useMemo(() => client.files.within(workspace), [client, workspace]);
  const changeId = change.id;
  const repos = repoPathsOf(change);
  // What people write anyway, so it is there to edit rather than to type.
  const suggestion = change.title ? `${changeId} ${change.title}` : changeId;

  const [statuses, setStatuses] = useState<Record<string, LocalStatus>>({});
  const [focus, setFocus] = useState<Focus | null>(() => stillThere(filesTabOf(thisChange).focus, repos));
  const [tab, setTab] = useState<ListTab>(() => filesTabOf(thisChange).tab);
  useEffect(() => seeFilesTab(thisChange, { focus, tab }), [thisChange, focus, tab]);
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

  const fingerprint = (repo: string): string => fingerprintOf(statuses[repo]);

  /** Something was made or moved in a root: a file is shown, the trees and statuses read again,
   * and what the tree will not show — git lists neither ignored paths nor empty folders — said. */
  const placedIn = (
    repo: string | undefined,
    placed: FilePlaced,
    kind: "file" | "folder" | "copied" | "moved",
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

  /** Something moved, perhaps to another root: a file shown from it is followed to where it is now. */
  const movedIn = (from: TreePlace, to: TreePlace, placed: FilePlaced): void => {
    setFocus((now) =>
      now?.kind === "file" && now.repo === from.repo && goneWith(now.file, from.file)
        ? { ...now, repo: to.repo, file: movedPath(now.file, from.file, to.file) }
        : now,
    );
    placedIn(to.repo, placed, "moved");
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

  const body = useRef<HTMLDivElement>(null);
  const edge = useResizeEdge({
    pref: LIST_WIDTH_KEY,
    initial: LIST_DEFAULT,
    min: FILES_LIST_MIN,
    side: "left",
    room: () => {
      if (body.current === null) return null;
      const { left, width } = body.current.getBoundingClientRect();
      return { fixed: left, clamp: (wanted) => clampListWidth(wanted, width) };
    },
  });

  const list = useCollapsiblePane(LIST_PANE_KEY);

  const tabButtons = useRef(new Map<ListTab, HTMLButtonElement | null>());
  const goToFile = useRef<HTMLButtonElement>(null);
  /** The arrow keys move between the tabs, opening the one they reach. */
  const onTabKey = (event: KeyboardEvent): void => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next: ListTab = tab === "git" ? "files" : "git";
    setTab(next);
    tabButtons.current.get(next)?.focus();
  };
  // The letters the page's other groups leave free.
  useLeaderGroup("files-tab", "nml", () => [
    list.collapsed
      ? null
      : {
          kind: "selector",
          items: () => LIST_TABS.map(({ id }) => ({ element: tabButtons.current.get(id) ?? null })),
        },
    list.collapsed ? null : { kind: "target", element: goToFile.current },
    { kind: "target", element: list.button.current },
  ]);

  const messages = (
    <>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="notice">{notice}</div>}
    </>
  );

  return (
    <div
      className={list.collapsed ? "local collapsed" : "local"}
      ref={body}
      style={{ "--files-list-width": `${edge.width}px` } as CSSProperties}
    >
      {list.collapsed && (
        <>
          <CollapsedRail pane={list} name={LIST_NAME} />
          {/* The list says these; put away, they are said over the viewer. */}
          <div className="local-messages">{messages}</div>
        </>
      )}
      {/* Hidden, not unmounted, so the tree comes back with its folders and filter as they were. */}
      <div className={tab === "files" ? "files browsing" : "files"} hidden={list.collapsed}>
        <div className="subtabs">
          <div role="tablist" aria-label="Git or files" onKeyDown={onTabKey}>
            {LIST_TABS.map(({ id, label }) => (
              <button
                key={id}
                ref={(element) => void tabButtons.current.set(id, element)}
                type="button"
                role="tab"
                id={`files-tab-${id}`}
                className={tab === id ? "tab current" : "tab"}
                aria-selected={tab === id}
                aria-controls="files-tab-panel"
                tabIndex={tab === id ? 0 : -1}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            ref={goToFile}
            type="button"
            className="go-to-file"
            title="find a file of the change by part of its name"
            onClick={() => setQuickOpen(true)}
          >
            Go to file…
          </button>
          {!list.collapsed && <CollapseButton pane={list} name={LIST_NAME} />}
        </div>
        {!list.collapsed && messages}
        {quickOpen && (
          <QuickOpenDialog
            changeId={changeId}
            workspace={workspace}
            repos={repos}
            onPick={(repo, file) => {
              setFocus({ kind: "file", repo, file });
              // Where the file is in the change is what the tree shows.
              setTab("files");
            }}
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
        {tab === "git" ? (
          <div role="tabpanel" id="files-tab-panel" aria-labelledby="files-tab-git">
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
                          focus?.kind === "repository" && focus.repo === repo
                            ? "repo-name selected"
                            : "repo-name"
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
        ) : (
          <div
            className="change-files"
            role="tabpanel"
            id="files-tab-panel"
            aria-labelledby="files-tab-files"
          >
            <ChangeFiles
              api={api}
              {...(workspace === undefined ? {} : { workspace })}
              changeId={changeId}
              repos={repos}
              statuses={statuses}
              generationOf={(repo) => `${repo === undefined ? polls : fingerprint(repo)}#${placements}`}
              finished={finished}
              shown={
                focus?.kind === "file"
                  ? { repo: focus.repo, file: focus.file }
                  : focus?.kind === "diff"
                    ? { repo: focus.selection.repo, file: focus.selection.file }
                    : null
              }
              onOpen={(repo, file) => setFocus({ kind: "file", repo, file })}
              onPlaced={placedIn}
              onMoved={movedIn}
              onDeleted={deletedIn}
            />
          </div>
        )}
      </div>
      {!list.collapsed && <ResizeHandle edge={edge} label="Resize the file list" />}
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
        onOpen={(repo, file) => setFocus({ kind: "file", repo, file })}
      />
    </div>
  );
}
