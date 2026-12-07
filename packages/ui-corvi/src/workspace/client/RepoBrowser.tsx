import { type JSX, type KeyboardEvent, type RefObject, useCallback, useEffect, useState } from "react";
import type { CorviClient } from "@corvi/client";
import { apiClient, type Branches, type Entry, type Listing, type Selection } from "../../app-root/api.ts";
import { digitOf } from "../../app-root/keyboard/leader.tsx";
import { DirectoryListing, type KeyLine } from "./DirectoryListing.tsx";
import { fetchListing } from "./repoListing.ts";

/** Directory browser, unbounded: it opens where the context's repositories directory says and
 * can walk anywhere from there. Browsing and selecting are separate actions on every row,
 * because a directory can be both a repository and a parent of others. How a repository is
 * worked on is two questions per selected repository on the right — where its checkout lives,
 * and which branch it uses — plus what that branch starts from and merges into.
 *
 * Above the listing sits a strip of the repositories this context's recent changes used, so the
 * one worked on last week is a click away rather than a walk through the tree. Each chip is
 * numbered, and Alt with its number adds it from anywhere in the browser — the filter, a row or
 * a chip — so the strip is as keyboard-driven as the listing under it. */
export function RepoBrowser({
  selected,
  onAdd,
  onRemove,
  onChange,
  workspace,
  client = apiClient,
  filterRef,
}: {
  /** Repositories already chosen, with their mode and base branch. */
  selected: Selection[];
  /** Which context's repositories directory to open on; undefined is the global one. */
  workspace?: string;
  /** The source to read through: the local server, or the gateway client of the workspace this
   * browser is for. The workspace id above is the one THAT server knows the context by. */
  client?: CorviClient;
  /** The filter, so the dialog showing this browser can give it the keyboard when it opens. */
  filterRef?: RefObject<HTMLInputElement | null>;
  onAdd: (absolutePath: string) => void;
  onRemove: (absolutePath: string) => void;
  onChange: (absolutePath: string, patch: Partial<Selection>) => void;
}): JSX.Element {
  const [listing, setListing] = useState<Listing>({ path: "", entries: [] });
  const [error, setError] = useState<string | null>(null);
  // Whether dot-directories are shown. The server withholds them, so this is part of the
  // request rather than a filter over the answer.
  const [showHidden, setShowHidden] = useState(false);
  // Branches per repository, fetched once each: the base selector needs somewhere to choose from.
  const [branches, setBranches] = useState<Record<string, Branches>>({});
  // The repositories recent changes used. A convenience: when the server cannot say, the strip is
  // simply absent and browsing works as before.
  const [recent, setRecent] = useState<readonly Entry[]>([]);

  // No argument opens the configured starting directory; an explicit path is an absolute
  // directory to browse, which is how "up" and a click on a name both work.
  const open = useCallback(
    (path: string | undefined, hidden: boolean): void => {
      fetchListing({ path, workspace, hidden }, client)
        .then(setListing)
        .catch((e: Error) => setError(e.message));
    },
    [workspace, client],
  );
  // Opens the start directory once and whenever the context changes; the hidden flag is read at
  // that moment, so a later tick refetches the directory on screen rather than resetting here.
  useEffect(() => open(undefined, showHidden), [open]);

  // Each context asks its own server, and one context's recents never stand in for another's:
  // the strip empties first, stays empty when the answer fails, and a superseded request is
  // cancelled rather than left to land late.
  useEffect(() => {
    const request = new AbortController();
    setRecent([]);
    client.repositories
      .recent(workspace, { signal: request.signal })
      .then(({ entries }) => {
        if (!request.signal.aborted) setRecent(entries);
      })
      .catch(() => {
        if (!request.signal.aborted) setRecent([]);
      });
    return () => request.abort();
  }, [workspace, client]);

  const show = (next: boolean): void => {
    setShowHidden(next);
    open(listing.path || undefined, next);
  };

  // Every selected repository needs its branches, whether it was just added or came with the
  // change; the default is what a repository starts from unless you say otherwise.
  useEffect(() => {
    for (const { path } of selected) {
      if (branches[path]) continue;
      setBranches((known) => ({ ...known, [path]: { branches: [] } })); // claim it, fetch once
      client.repositories
        .branches(path)
        .then((found) => setBranches((known) => ({ ...known, [path]: found })))
        .catch(() => {});
    }
  }, [selected, client]);

  const added = (path: string): boolean => selected.some((s) => s.path === path);

  /** Alt+1 to Alt+8 add the recent repository with that number. Alt alone: a chord with Ctrl,
   * Meta or Shift belongs to someone else. Matched on `code`, as the listing's chords are, so
   * macOS's Option characters never change which number was pressed. A number with no chip, or
   * a chip already added, leaves the key alone. The listing below takes only Alt+↑ under Alt and
   * lets the rest through to here. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = digitOf(event.code);
    const entry = index === undefined ? undefined : recent[index];
    if (entry === undefined || added(entry.path)) return;
    event.preventDefault();
    onAdd(entry.path);
  };

  // The chord is in the keymap only while there are chips for it to press.
  const recentKeys: readonly KeyLine[] =
    recent.length === 0
      ? []
      : [{ keys: recent.length === 1 ? "Alt+1" : `Alt+1–${recent.length}`, what: "add recent" }];

  return (
    <div className="browser" onKeyDown={onKeyDown}>
      {error && <div className="error-banner">{error}</div>}
      <div className="panes">
        <div className="pane">
          {recent.length > 0 && (
            <div className="recent" role="group" aria-label="Recent repositories">
              <span className="caption">Recent</span>
              {recent.map(({ path, name }, index) => (
                <button
                  key={path}
                  type="button"
                  className="chip"
                  title={added(path) ? `${path} (added)` : `${path} · Alt+${index + 1}`}
                  aria-keyshortcuts={added(path) ? undefined : `Alt+${index + 1}`}
                  disabled={added(path)}
                  onClick={() => onAdd(path)}
                >
                  <kbd aria-hidden="true">{index + 1}</kbd>
                  {added(path) && <span aria-hidden="true">✓ </span>}
                  {name}
                </button>
              ))}
            </div>
          )}
          <DirectoryListing
            listing={listing}
            filterRef={filterRef}
            onOpen={(path) => open(path, showHidden)}
            showHidden={showHidden}
            onShowHidden={show}
            showRepoTag
            extraKeys={recentKeys}
            action={{
              label: (entry) => (added(entry.path) ? "Added" : "Add"),
              hint: "add",
              disabled: (entry) => !entry.isRepo || added(entry.path),
              title: (entry) => (entry.isRepo ? undefined : "not a git repository"),
              run: (entry) => onAdd(entry.path),
            }}
          />
        </div>

        <div className="pane selected-pane">
          <div className="breadcrumb">Selected ({selected.length})</div>
          <ul className="entries">
            {selected.map(({ path, location, branch, base, target }) => {
              const known = branches[path];
              const names = known?.branches.length ? known.branches : [base ?? known?.default ?? "loading…"];
              const startFrom = base ?? known?.default ?? "";
              return (
                <li key={path} className="selection">
                  <div className="row">
                    <span className="path">{path}</span>
                    <button type="button" title="Remove" aria-label="Remove" onClick={() => onRemove(path)}>
                      ✕
                    </button>
                  </div>
                  <div className="fields">
                    <label className="field">
                      <span className="caption">
                        Checkout
                        <span
                          className="info"
                          title="where this repository's checkout lives: a new worktree in the change directory, or the repository's own checkout, used in place"
                        >
                          ⓘ
                        </span>
                      </span>
                      <select
                        value={location}
                        onChange={(e) =>
                          onChange(path, {
                            location: e.target.value === "original" ? "original" : "new",
                            // A new worktree cannot adopt the branch a source checkout has
                            // checked out: that branch is already live there.
                            ...(e.target.value !== "original" && branch.kind === "current"
                              ? { branch: { kind: "change" as const } }
                              : {}),
                          })
                        }
                      >
                        <option value="new">New worktree</option>
                        <option value="original">In place</option>
                      </select>
                    </label>
                    <label className="field">
                      <span className="caption">
                        Branch
                        <span
                          className="info"
                          title="which branch the work uses: the change's own (created when missing), an existing branch by name, or whatever the checkout has checked out now"
                        >
                          ⓘ
                        </span>
                      </span>
                      <select
                        value={branch.kind}
                        onChange={(e) =>
                          onChange(path, {
                            branch:
                              e.target.value === "current"
                                ? { kind: "current" }
                                : e.target.value === "existing"
                                  ? { kind: "existing", name: known?.default ?? names[0] ?? "main" }
                                  : { kind: "change" },
                          })
                        }
                      >
                        <option value="change">New branch</option>
                        <option
                          value="current"
                          disabled={location === "new"}
                          title={
                            location === "new"
                              ? "a new worktree cannot use the branch a source checkout has checked out"
                              : undefined
                          }
                        >
                          Current branch
                        </option>
                        <option value="existing">Existing branch</option>
                      </select>
                    </label>
                    {branch.kind === "existing" && (
                      <label className="field">
                        <span className="caption">
                          Branch name
                          <span
                            className="info"
                            title="the existing branch to use; a remote-only name gets a local branch tracking it. It is never created"
                          >
                            ⓘ
                          </span>
                        </span>
                        <select
                          className="name"
                          value={branch.name}
                          onChange={(e) =>
                            onChange(path, { branch: { kind: "existing", name: e.target.value } })
                          }
                        >
                          {names.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {branch.kind === "change" && (
                      <label className="field">
                        <span className="caption">
                          Starts from
                          <span
                            className="info"
                            title="the branch a new branch grows out of — the repository's default unless this change stacks on another one"
                          >
                            ⓘ
                          </span>
                        </span>
                        <select
                          className="base"
                          value={startFrom}
                          onChange={(e) => onChange(path, { base: e.target.value })}
                        >
                          {names.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="field">
                      <span className="caption">
                        Merges into
                        <span
                          className="info"
                          title="what a pull request targets — the repository's default unless this change stacks on another one"
                        >
                          ⓘ
                        </span>
                      </span>
                      <select
                        className="target"
                        value={target ?? ""}
                        onChange={(e) => onChange(path, { target: e.target.value || undefined })}
                      >
                        <option value="">(repository default)</option>
                        {names.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </li>
              );
            })}
            {selected.length === 0 && <li className="hint">no repositories selected</li>}
          </ul>
        </div>
      </div>
    </div>
  );
}
