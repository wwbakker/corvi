import { type JSX, useEffect, useState } from "react";
import { ClientError } from "@corvi/client";
import { TextSchema } from "@corvi/contracts/api";
import type { LocalStatus, Selection } from "@corvi/contracts/integrations/review";
import type { FilePlaced } from "@corvi/contracts/files";
import { useChangeWireClient } from "../../app-root/sources/sources.ts";
import { FileViewer } from "../../file-browser/FileViewer.tsx";
import { rootOf } from "../../file-browser/treePaths.ts";
import { Diff } from "./LocalRows.tsx";
import { reviewUrl } from "./reviewUrl.ts";
import { isChangeRecord, isChangeShelf } from "@corvi/contracts/files";

/** What the right-hand pane is showing: one file's diff, a whole repository's, a file of a
 * checkout as it is, or a shelf's patch. One of them at a time, so picking one is leaving the
 * others. */
export type Focus =
  | { readonly kind: "diff"; readonly selection: Selection }
  | { readonly kind: "repository"; readonly repo: string }
  /** A file of a repository's checkout, or — with no repository — of the change's own folder. */
  | { readonly kind: "file"; readonly repo: string | undefined; readonly file: string }
  | { readonly kind: "shelf"; readonly id: string };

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

/** A repository's uncommitted files as one string: it changes when any of them does, which is
 * when what is shown of the repository has to be read again. */
export const fingerprintOf = (status: LocalStatus | undefined): string =>
  (status?.files ?? []).map((f) => `${f.path}${f.index}${f.worktree}`).join("|");

/**
 * The review tab's right-hand pane: what the list's focus is on — a file's diff, a repository's
 * whole diff, a shelf's patch, or a file of a checkout as it is. It reads what it shows and reads
 * it again when the files underneath change; a read that fails is the tab's error to show.
 */
export function FocusPane({
  focus,
  statuses,
  changeId,
  workspace,
  changeKey,
  finished,
  onError,
  onRenamed,
  onDeleted,
  onOpen,
}: {
  focus: Focus | null;
  /** Each repository's status as the list last read it. */
  statuses: Readonly<Record<string, LocalStatus>>;
  changeId: string;
  workspace?: string;
  /** Which change, on which server: what a file's editor is keyed by. */
  changeKey: string;
  /** A finished change's files are a record: shown, not edited. */
  finished: boolean;
  onError: (message: string) => void;
  /** A file shown here was renamed: where it is now, in the same root. */
  onRenamed: (repo: string | undefined, placed: FilePlaced) => void;
  /** A file shown here was deleted. */
  onDeleted: (repo: string | undefined, file: string) => void;
  /** Show another file of a root (a template a shown one points to). */
  onOpen: (repo: string | undefined, file: string) => void;
}): JSX.Element {
  const wire = useChangeWireClient();
  const selected: Selection | null = focus?.kind === "diff" ? focus.selection : null;
  const viewing = focus?.kind === "shelf" ? focus.id : null;
  const [diff, setDiff] = useState<string | null>(null);
  const [patch, setPatch] = useState<string | null>(null);

  // The diff follows the selection, and is re-read whenever the file changes underneath: the
  // point of the pane is watching your own edits appear.
  const focusedRepo =
    focus?.kind === "diff" ? focus.selection.repo : focus?.kind === "repository" ? focus.repo : null;
  // Committed, shelved or reverted since it was picked: there is no diff to show, which is said.
  const status = selected === null ? undefined : statuses[selected.repo];
  const settled =
    selected !== null &&
    status !== undefined &&
    !status.error &&
    !status.files.some(
      (file) =>
        file.path === selected.file && (selected.staged ? file.staged : file.unstaged || file.untracked),
    );
  const fingerprint = focusedRepo ? fingerprintOf(statuses[focusedRepo]) : "";
  useEffect(() => {
    if (!selected) return setDiff(null);
    const query =
      `path=${encodeURIComponent(selected.repo)}&file=${encodeURIComponent(selected.file)}` +
      `&staged=${selected.staged ? 1 : 0}&untracked=${selected.untracked ? 1 : 0}`;
    wire
      .request("GET", reviewUrl(`/ext/review/changes/${changeId}/local/diff?${query}`, workspace), TextSchema)
      .then((r) => setDiff(r.text ?? ""))
      .catch((e: Error) => onError(e.message));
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
          reviewUrl(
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
      .catch((e: Error) => alive && onError(e.message));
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
        reviewUrl(
          `/ext/review/changes/${changeId}/shelves/patch?shelf=${encodeURIComponent(viewing)}`,
          workspace,
        ),
        TextSchema,
      )
      .then((r) => setPatch(r.text ?? ""))
      .catch((e: Error) => onError(e.message));
  }, [changeId, viewing, workspace]);

  return (
    <div className={focus?.kind === "file" ? "diff-pane showing-file" : "diff-pane"}>
      {focus?.kind === "file" ? (
        <FileViewer
          key={`${changeKey}\n${focus.repo ?? ""}\n${focus.file}`}
          root={rootOf(changeId, focus.repo)}
          workspace={workspace}
          file={focus.file}
          readOnly={
            finished ||
            (focus.repo === undefined && (isChangeRecord(focus.file) || isChangeShelf(focus.file)))
          }
          onRenamed={(placed) => onRenamed(focus.repo, placed)}
          onDeleted={() => onDeleted(focus.repo, focus.file)}
          onOpen={(file) => onOpen(focus.repo, file)}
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
        settled ? (
          <p className="hint">
            {selected.file} has no {selected.staged ? "staged" : "unstaged"} changes any more
          </p>
        ) : diff === null ? (
          <p className="hint">loading…</p>
        ) : (
          <Diff text={diff} />
        )
      ) : (
        <p className="hint">
          select a file to see what changed in it, a repository for all of it, or a file under Files to open
          it
        </p>
      )}
    </div>
  );
}
