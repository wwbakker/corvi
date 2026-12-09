/**
 * Quick open: every file of the change — its own folder and each repository's checkout, as the
 * trees list them — filtered by a few typed characters, and the one picked opened in the pane.
 * Mounted while it is open: each opening reads the lists afresh, since files come and go.
 */
import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { FileListSchema } from "@corvi/contracts/integrations/review";
import { useChangeWireClient } from "../../app-root/sources/sources.ts";
import { useDialog } from "../../app-root/ui/useDialog.ts";
import { rankPaths } from "./quickOpen.ts";
import { reviewUrl } from "./reviewUrl.ts";

/** How many matches are listed: enough to scroll through, few enough to render on every key. */
const SHOWN = 100;

/** One file the dialog can open: which root it is in, and where in it. */
type Candidate = { readonly repo: string | undefined; readonly path: string };

/** What one root's list came back as. */
type RootList =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly files: readonly string[]; readonly truncated: boolean }
  | { readonly state: "failed"; readonly error: string };

/** A root's name as the pane's headings say it. */
const rootName = (repo: string | undefined): string =>
  repo === undefined ? "change folder" : (repo.split("/").pop() ?? repo);

/** The path with the matched characters marked. */
function Highlighted({ path, positions }: { path: string; positions: readonly number[] }): JSX.Element {
  const marked = new Set(positions);
  const parts: JSX.Element[] = [];
  let run = "";
  let runMarked = false;
  const flush = (key: number): void => {
    if (run === "") return;
    parts.push(runMarked ? <mark key={key}>{run}</mark> : <span key={key}>{run}</span>);
    run = "";
  };
  for (let i = 0; i < path.length; i++) {
    const isMarked = marked.has(i);
    if (isMarked !== runMarked) {
      flush(i);
      runMarked = isMarked;
    }
    run += path[i];
  }
  flush(path.length);
  return <>{parts}</>;
}

export function QuickOpenDialog({
  changeId,
  workspace,
  repos,
  onPick,
  onClose,
}: {
  changeId: string;
  workspace?: string;
  /** The change's repositories, as it names them. */
  repos: readonly string[];
  onPick: (repo: string | undefined, file: string) => void;
  onClose: () => void;
}): JSX.Element {
  const wire = useChangeWireClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const ref = useDialog(true, inputRef);
  const roots: readonly (string | undefined)[] = useMemo(() => [undefined, ...repos], [repos.join("|")]);
  const [lists, setLists] = useState<ReadonlyMap<string | undefined, RootList>>(
    () => new Map(roots.map((root) => [root, { state: "loading" }])),
  );
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  useEffect(() => {
    let alive = true;
    for (const root of roots) {
      const path =
        `/ext/review/changes/${changeId}/files` +
        (root === undefined ? "" : `?path=${encodeURIComponent(root)}`);
      wire
        .request("GET", reviewUrl(path, workspace), FileListSchema)
        .then((list) => {
          if (alive) {
            setLists((all) =>
              new Map(all).set(root, { state: "ready", files: list.files, truncated: list.truncated }),
            );
          }
        })
        .catch((e: Error) => {
          if (alive) setLists((all) => new Map(all).set(root, { state: "failed", error: e.message }));
        });
    }
    return () => {
      alive = false;
    };
  }, [changeId, workspace, wire, roots]);

  const candidates = useMemo(
    () =>
      roots.flatMap((root): Candidate[] => {
        const list = lists.get(root);
        return list?.state === "ready" ? list.files.map((path) => ({ repo: root, path })) : [];
      }),
    [lists, roots],
  );
  const matches = useMemo(() => rankPaths(query, candidates, SHOWN), [query, candidates]);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (candidate: Candidate | undefined): void => {
    if (candidate === undefined) return;
    onPick(candidate.repo, candidate.path);
    onClose();
  };

  const loading = roots.filter((root) => lists.get(root)?.state === "loading").length;
  const notes = roots.flatMap((root) => {
    const list = lists.get(root);
    if (list?.state === "failed") return [`${rootName(root)}: ${list.error}`];
    if (list?.state === "ready" && list.truncated) {
      return [`${rootName(root)}: only the first ${list.files.length} files are searched`];
    }
    return [];
  });

  return (
    <dialog
      ref={ref}
      className="wide quick-open"
      aria-label="Go to file"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <input
        ref={inputRef}
        type="search"
        aria-label="File name"
        placeholder="Type part of a file's name"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((now) => Math.min(now + 1, Math.max(matches.length - 1, 0)));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((now) => Math.max(now - 1, 0));
          } else if (event.key === "Enter") {
            event.preventDefault();
            pick(matches[active]);
          }
        }}
      />
      {notes.map((note) => (
        <p key={note} className="hint error">
          {note}
        </p>
      ))}
      {matches.length === 0 ? (
        <p className="hint">{loading > 0 ? "reading the file lists…" : "no file matches"}</p>
      ) : (
        <ul ref={listRef} className="quick-open-list" role="listbox" aria-label="Matching files">
          {matches.map((match, index) => (
            <li
              key={`${match.repo ?? ""}\n${match.path}`}
              data-index={index}
              role="option"
              aria-selected={index === active}
              className={index === active ? "active" : undefined}
              onMouseMove={() => setActive(index)}
              onClick={() => pick(match)}
            >
              <span className="quick-open-path">
                <Highlighted path={match.path} positions={match.match.positions} />
              </span>
              <span className="quick-open-root">{rootName(match.repo)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="dialog-actions">
        <span className="hint">↑↓ to move, Enter to open{loading > 0 ? " · still reading…" : ""}</span>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
