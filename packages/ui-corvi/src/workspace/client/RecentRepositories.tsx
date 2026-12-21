/**
 * The repositories a context's recent changes used, as a strip of chips that each add one. The
 * repository browser shows it above its listing, and the feedback forms under their field.
 */
import { type JSX, useEffect, useState } from "react";
import type { CorviClient } from "@corvi/client";
import type { Entry } from "../../app-root/api.ts";

/** The recent repositories of `workspace`, most recently active change first. A convenience: while
 * the server has not answered, or when it cannot, there are none.
 *
 * Each context asks its own server, and one context's recents never stand in for another's: the
 * list empties first, stays empty when the answer fails, and a superseded request is cancelled
 * rather than left to land late. */
export function useRecentRepositories(workspace: string | undefined, client: CorviClient): readonly Entry[] {
  const [recent, setRecent] = useState<readonly Entry[]>([]);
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
  return recent;
}

export function RecentRepositories({
  entries,
  isAdded,
  onAdd,
  numbered = false,
}: {
  readonly entries: readonly Entry[];
  readonly isAdded: (absolutePath: string) => boolean;
  readonly onAdd: (absolutePath: string) => void;
  /** Whether each chip shows its number, for a caller that adds it on Alt with that number. */
  readonly numbered?: boolean;
}): JSX.Element | null {
  if (entries.length === 0) return null;
  return (
    <div className="recent-repositories" role="group" aria-label="Recent repositories">
      <span className="caption">Recent</span>
      {entries.map(({ path, name }, index) => {
        const added = isAdded(path);
        const chord = numbered && !added ? `Alt+${index + 1}` : undefined;
        return (
          <button
            key={path}
            type="button"
            className="chip"
            title={added ? `${path} (added)` : chord ? `${path} · ${chord}` : path}
            aria-keyshortcuts={chord}
            // `aria-disabled`, not `disabled`: a click that adds a repository would otherwise drop the
            // focus, and with it the dialog's Ctrl+Enter.
            aria-disabled={added}
            onClick={() => {
              if (!added) onAdd(path);
            }}
          >
            {numbered && <kbd aria-hidden="true">{index + 1}</kbd>}
            {added && <span aria-hidden="true">✓ </span>}
            {name}
          </button>
        );
      })}
    </div>
  );
}
