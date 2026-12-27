import { type JSX, type KeyboardEvent, useEffect, useState } from "react";
import type { CorviClient } from "@corvi/client";
import type { FileEntry } from "@corvi/ui-file-browser/browser";
import { apiClient, type Branches, type Selection } from "../../app-root/api.ts";
import { digitOf } from "../../app-root/keyboard/leader.tsx";
import { absolutePathOf, browserPathOf } from "./diskProvider.ts";
import { DiskBrowser } from "./DiskBrowser.tsx";
import { RecentRepositories, useRecentRepositories } from "./RecentRepositories.tsx";

/** Directory browser, unbounded: it opens where the context's repositories directory says and
 * can walk anywhere from there, in the file browser's directories-only mode. A repository carries
 * a mark; Enter or a double-click on one adds it (or takes it out again), and so does its menu's
 * entry; on a plain folder they open it. How a repository is worked on is two questions per
 * selected repository on the right — where its checkout lives, and which branch it uses — plus
 * what that branch starts from and merges into.
 *
 * Above the tree sits a strip of the repositories this context's recent changes used, so the
 * one worked on last week is a click away rather than a walk through the tree. Each chip is
 * numbered, and Alt with its number adds it from anywhere in the browser, so the strip is as
 * keyboard-driven as the tree under it. */
/** The kind the checkout picker's option names. */
const kindOf = (option: string): "clone" | "worktree" => (option === "clone" ? "clone" : "worktree");

export function RepoBrowser({
  selected,
  onAdd,
  onRemove,
  onChange,
  workspace,
  client = apiClient,
  listOnly = false,
}: {
  /** Repositories already chosen, with their mode and base branch. */
  selected: Selection[];
  /** Which context's repositories directory to open on; undefined is the global one. */
  workspace?: string;
  /** The source to read through: the local server, or the gateway client of the workspace this
   * browser is for. The workspace id above is the one THAT server knows the context by. */
  client?: CorviClient;
  onAdd: (absolutePath: string) => void;
  onRemove: (absolutePath: string) => void;
  onChange?: (absolutePath: string, patch: Partial<Selection>) => void;
  /** Only which repositories are chosen: nothing is asked of how each is checked out. */
  listOnly?: boolean;
}): JSX.Element {
  // Branches per repository, fetched once each: the base selector needs somewhere to choose from.
  const [branches, setBranches] = useState<Record<string, Branches>>({});
  const recent = useRecentRepositories(workspace, client);

  // Every selected repository needs its branches, whether it was just added or came with the
  // change; the default is what a repository starts from unless you say otherwise.
  useEffect(() => {
    if (listOnly) return;
    for (const { path } of selected) {
      if (branches[path]) continue;
      setBranches((known) => ({ ...known, [path]: { branches: [] } })); // claim it, fetch once
      client.repositories
        .branches(path)
        .then((found) => setBranches((known) => ({ ...known, [path]: found })))
        .catch(() => {});
    }
  }, [selected, client, listOnly]);

  const added = (path: string): boolean => selected.some((s) => s.path === path);
  const toggle = (path: string): void => (added(path) ? onRemove(path) : onAdd(path));

  /** Alt+1 to Alt+8 add the recent repository with that number. Alt alone: a chord with Ctrl,
   * Meta or Shift belongs to someone else. Matched on `code`, so macOS's Option characters never
   * change which number was pressed. A number with no chip, or a chip already added, leaves the
   * key alone. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = digitOf(event.code);
    const entry = index === undefined ? undefined : recent[index];
    if (entry === undefined || added(entry.path)) return;
    event.preventDefault();
    onAdd(entry.path);
  };

  return (
    <div className="browser" onKeyDown={onKeyDown}>
      <div className="panes">
        <div className="pane">
          <RecentRepositories entries={recent} isAdded={added} onAdd={onAdd} numbered />
          <DiskBrowser
            workspace={workspace}
            client={client}
            label="Directories and repositories"
            leaderGroup="repository-browser"
            autoFocus
            decorate={(entry: FileEntry, disk) => {
              if (!disk.isRepository(entry.path)) return undefined;
              return added(absolutePathOf(entry.path))
                ? { mark: { text: "added", tone: "add", label: "a repository, added" } }
                : { mark: { text: "repo", tone: "info", label: "a repository" } };
            }}
            menuItems={(entries, disk) => {
              const repositories = entries.filter((entry) => disk.isRepository(entry.path));
              if (repositories.length !== 1) return [];
              const path = absolutePathOf(repositories[0]!.path);
              return [
                added(path)
                  ? {
                      label: listOnly ? "Take out" : "Remove from the change",
                      run: () => onRemove(path),
                      separatorBefore: true,
                    }
                  : {
                      label: listOnly ? "Add" : "Add to the change",
                      run: () => onAdd(path),
                      separatorBefore: true,
                    },
              ];
            }}
            onPick={(directory, disk) => {
              // A plain folder is not a pick: it opens, to walk into.
              if (!disk.isRepository(browserPathOf(directory))) return false;
              toggle(directory);
              return undefined;
            }}
          />
        </div>

        <div className="pane selected-pane">
          <div className="breadcrumb">Selected ({selected.length})</div>
          <ul className="entries">
            {selected.map(({ path, location, kind, branch, base, target }) => {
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
                  {!listOnly && (
                    <div className="fields">
                      <label className="field">
                        <span className="caption">
                          Checkout
                          <span
                            className="info"
                            title="where this repository's checkout lives: a new worktree in the change directory, which shares the repository's branches; a new clone there, which is a whole repository of its own; or the repository's own checkout, used in place"
                          >
                            ⓘ
                          </span>
                        </span>
                        <select
                          value={location === "original" ? "original" : (kind ?? "worktree")}
                          onChange={(e) =>
                            onChange?.(path, {
                              location: e.target.value === "original" ? "original" : "new",
                              // Only a checkout Corvi makes has a kind; one used in place has none.
                              kind: e.target.value === "original" ? undefined : kindOf(e.target.value),
                              // A new checkout cannot adopt the branch a source checkout has
                              // checked out: that branch is already live there.
                              ...(e.target.value !== "original" && branch.kind === "current"
                                ? { branch: { kind: "change" as const } }
                                : {}),
                            })
                          }
                        >
                          <option value="worktree">New worktree</option>
                          <option value="clone">New clone</option>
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
                            onChange?.(path, {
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
                              onChange?.(path, { branch: { kind: "existing", name: e.target.value } })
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
                            onChange={(e) => onChange?.(path, { base: e.target.value })}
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
                          onChange={(e) => onChange?.(path, { target: e.target.value || undefined })}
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
                  )}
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
