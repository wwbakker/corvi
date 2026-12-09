import { type JSX, useRef, useState } from "react";
import type { CorviClient } from "@corvi/client";
import type { Entry, Selection } from "../../app-root/api.ts";
import { useConfirmShortcut } from "../../app-root/keyboard/confirmShortcut.ts";
import { useDialog } from "../../app-root/ui/useDialog.ts";
import { RecentRepositories } from "./RecentRepositories.tsx";
import { RepoBrowser } from "./RepoBrowser.tsx";

/** How many recent repositories the field itself offers: one line of them. The browser has the rest. */
const INLINE_RECENT_LIMIT = 5;

/** The repositories, as the small list of what is picked and the browser behind "Edit…". Each
 * one answers two questions: where its checkout lives — a new worktree in the change directory,
 * or the repository's own checkout in place — and which branch it uses. */
export function ReposField({
  workspace,
  client,
  branchLabel,
  repos,
  recent = [],
  onAdd,
  onRemove,
  onChange,
}: {
  workspace?: string;
  /** The source to browse through: the local server, or the gateway client for a remote
   * context. `workspace` is the id that server knows the context by. */
  client: CorviClient;
  /** What a checkout on the change's own branch is called here: the branch the change named. */
  branchLabel: string;
  repos: Selection[];
  /** The context's recent repositories, most recent first: the first few are offered under the
   * field, one click each. Without them they are only behind "Edit…". */
  recent?: readonly Entry[];
  onAdd: (path: string) => void;
  onRemove: (path: string) => void;
  onChange: (path: string, patch: Partial<Selection>) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const filter = useRef<HTMLInputElement>(null);
  const ref = useDialog(open, filter);
  useConfirmShortcut(ref, open, () => setOpen(false));

  return (
    <div className="field repos-field">
      <span className="label">Repositories</span>
      {repos.length === 0 ? (
        <div className="row">
          <input aria-label="Repositories" value="none" readOnly className="none" />
          <button type="button" className="choose" data-leader-edit onClick={() => setOpen(true)}>
            Edit…
          </button>
        </div>
      ) : (
        <ul className="picked-repos">
          {repos.map((r) => (
            <li key={r.path}>
              <span className="name">{r.path.split("/").pop()}</span>
              <span className="what">
                {r.location === "new" ? "new worktree" : "in place"} ·{" "}
                {r.branch.kind === "change"
                  ? branchLabel
                  : r.branch.kind === "current"
                    ? "current branch"
                    : r.branch.name}
              </span>
            </li>
          ))}
        </ul>
      )}
      {repos.length > 0 && (
        <div className="row">
          <button type="button" className="choose" data-leader-edit onClick={() => setOpen(true)}>
            Edit…
          </button>
        </div>
      )}
      <RecentRepositories
        entries={recent.slice(0, INLINE_RECENT_LIMIT)}
        isAdded={(path) => repos.some((r) => r.path === path)}
        onAdd={onAdd}
      />
      <dialog ref={ref} className="wide" onClose={() => setOpen(false)}>
        <h3>Repositories</h3>
        <p className="hint">
          Select the repositories this change touches. Each one answers two questions: where its checkout
          lives — a <b>new worktree</b> in the change directory, or the repository's own checkout{" "}
          <b>in place</b> — and which branch it uses: the change&apos;s own (<code>{branchLabel}</code>), an{" "}
          <b>existing branch</b>, or the checkout&apos;s <b>current branch</b>. A new branch starts where{" "}
          <i>starts from</i> says, and a pull request merges into <i>merges into</i>.
        </p>
        {/* Mounted only while the dialog is open, so every opening starts the browser over: the
            start directory, an empty filter, the first row selected. */}
        {open && (
          <RepoBrowser
            filterRef={filter}
            workspace={workspace}
            client={client}
            selected={repos}
            onAdd={onAdd}
            onRemove={onRemove}
            onChange={onChange}
          />
        )}
        <div className="dialog-actions">
          <button type="button" onClick={() => setOpen(false)}>
            Close
            <kbd className="key-hint" aria-hidden="true">
              Ctrl+Enter
            </kbd>
          </button>
        </div>
      </dialog>
    </div>
  );
}
