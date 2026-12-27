/**
 * One change's record on its page: the reads (the change, its cards, tabs, widgets and completion
 * verdict, re-read on a source's recovery or retarget) and the lifecycle operations the page's
 * controls run — complete, cancel, reopen, rename, move — with the banners they leave. The page
 * (`ChangeView.tsx`) composes the views and the terminal around it.
 */
import { useEffect, useState } from "react";
import { ChangeId } from "@corvi/contracts/changes";
import type {
  ChangeState,
  Change,
  Completion,
  CompletionRefusal,
  CardInfo,
  CardSaved,
  ProvisionResult,
} from "../../app-root/api.ts";
import { useCached } from "../../app-root/cache.ts";
import { isFinished } from "../../domain/change.ts";
import { changeKey, useChangeClient, useSourceAvailability } from "../../app-root/sources/sources.ts";
import { forceQuestion, completionRefusal, isConflict } from "./refusals.ts";
import type { ChangeTabInfo } from "./changeTabs.ts";
import { forgetChange } from "../../app-root/remember.ts";
import type { WidgetInfo } from "../../integrations/client.tsx";

/** The message to show for whatever a request threw: typed client errors and plain errors both
 * carry one. */
const failureMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What the page reads and runs for one change. */
export type ChangeRecord = {
  /** The change's own source is unavailable: it is not asked, and the controls are disabled. */
  blocked: boolean;
  sourceGeneration: string;
  /** The change's key across sources, for what the page remembers of it. */
  key: string;
  change: Change | undefined;
  setChange: (change: Change) => void;
  infos: CardInfo[] | undefined;
  tabs: ChangeTabInfo[] | undefined;
  widgets: WidgetInfo[] | undefined;
  completion: Completion | undefined;
  completing: boolean;
  cancelling: boolean;
  reopening: boolean;
  moving: boolean;
  error: string | null;
  notice: string | null;
  setNotice: (notice: string | null) => void;
  /** The observer failures of the operation just performed. */
  after: ProvisionResult[];
  /** The change's name while it is being typed; null when it is not. */
  draft: string | null;
  setDraft: (draft: string | null) => void;
  /** Bumped to remount the dashboard's cards so they re-read the world. */
  generation: number;
  /** The refusal behind the complete-anyway dialog; null when no dialog is open. */
  refusal: CompletionRefusal | null;
  setRefusal: (refusal: CompletionRefusal | null) => void;
  /** The cancel dialog: null when closed, otherwise what would be discarded. */
  cancelWarning: string[] | null;
  setCancelWarning: (warning: string[] | null) => void;
  cancelAcked: boolean;
  setCancelAcked: (acked: boolean) => void;
  finished: boolean;
  saved: CardSaved;
  copyDescription: () => Promise<void>;
  complete: (force?: boolean) => void;
  cancel: (force?: boolean) => void;
  reopen: () => void;
  commitRename: (next: string) => void;
  moveTo: (state: ChangeState) => void;
  /** Put the change in a project of its workspace, or with `null` take it out of the one it is in. */
  moveToProject: (project: string | null) => Promise<void>;
};

export function useChangeRecord({
  id,
  source,
  onChanged,
}: {
  id: string;
  source: string;
  /** The change was renamed, completed or otherwise altered: the lists elsewhere are stale. */
  onChanged: () => void;
}): ChangeRecord {
  const client = useChangeClient();
  // The change's own source, not the chosen workspace: a direct link or "All work" banners too.
  const availability = useSourceAvailability(source);
  const blocked = availability.status._tag !== "available";
  const sourceGeneration = availability.generation;
  const key = changeKey(source, id);
  // Cached reads are keyed by target generation: a same-id retarget must not show the old
  // target's change, tabs, widgets, completion or plan, while a same-target outage keeps them.
  const cacheKey = `${key}@${sourceGeneration}`;
  const [change, setChange] = useCached<Change>(`${cacheKey}:change`);
  // Per change, not global: which components there are depends on the workspace it is in.
  const [infos, setInfos] = useCached<CardInfo[]>(`${cacheKey}:integrations`);
  // The tabs the change's page shows, per change for the same reason: they depend on the
  // workspace, and the server resolves that.
  const [tabs, setTabs] = useCached<ChangeTabInfo[]>(`${cacheKey}:tabs`);
  // The client-drawn widgets the dashboard shows, per change for the same reason.
  const [widgets, setWidgets] = useCached<WidgetInfo[]>(`${cacheKey}:widgets`);
  const [completion, setCompletion] = useCached<Completion>(`${cacheKey}:completion`);
  const [completing, setCompleting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The `change:completed`/`change:cancelled` observer failures of the operation just performed.
  // A successful observer reports nothing here, so it changes nothing visible.
  const [after, setAfter] = useState<ProvisionResult[]>([]);
  // The change's name, while you are typing a new one. null when you are not.
  const [draft, setDraft] = useState<string | null>(null);
  // Bumping this remounts the dashboard's cards, so they re-read the world after a merge.
  const [generation, setGeneration] = useState(0);
  // The refusal behind the override dialog: fresh, from the server, not the poll. Null when
  // no dialog is open.
  const [refusal, setRefusal] = useState<CompletionRefusal | null>(null);
  // A finished change has a Transcripts tab: the agent sessions kept when it was archived.
  const finished = change ? isFinished(change) : false;

  // The change itself and the list of components are cheap: no CLI calls behind either. A
  // blocked source is not asked; `blocked`/`sourceGeneration` in the deps re-read it on recovery
  // and re-read a retargeted target.
  useEffect(() => {
    if (blocked) return;
    client.changes
      .read(ChangeId.make(id))
      .then(setChange)
      .catch((e: Error) => setError(e.message));
    client.dashboard
      .cards(ChangeId.make(id))
      .then(setInfos)
      .catch((e: Error) => setError(e.message));
    client.dashboard
      .tabs(ChangeId.make(id))
      .then(setTabs)
      .catch((e: Error) => setError(e.message));
    client.dashboard
      .widgets(ChangeId.make(id))
      .then(setWidgets)
      .catch((e: Error) => setError(e.message));
  }, [id, source, client, blocked, sourceGeneration]);

  // Whether completing is allowed, refreshed alongside the widgets.
  useEffect(() => {
    if (change?.completedAt || blocked) return;
    const ac = new AbortController();
    const load = (): Promise<void> =>
      client.changes
        .completion(ChangeId.make(id), { signal: ac.signal })
        .then(setCompletion)
        .catch(() => {}); // keep the last verdict rather than blanking the button
    void load();
    const timer = setInterval(load, 15000);
    return () => {
      ac.abort();
      clearInterval(timer);
    };
  }, [id, source, client, change?.completedAt, generation, blocked, sourceGeneration]);

  // A card's editor saved: the change it wrote is the response, the lists elsewhere are stale,
  // and the cards remount to re-read the world — which is also what closes the editor's dialog.
  const saved: CardSaved = (updated, provision, notes) => {
    setChange(updated);
    onChanged();
    setGeneration((g) => g + 1);
    // An edit provisions its new checkouts too; what they reported is the same banner a
    // checkout run leaves behind.
    if (provision?.length) setAfter([...provision]);
    // What its removals said — an agent extension repointed away from a checkout, or left to
    // dangle — is not a failure: the notice says it.
    if (notes?.length) setNotice(notes.join("; "));
  };

  const copyDescription = (): Promise<void> =>
    client.changes
      .description(ChangeId.make(id))
      .then(({ text }) => navigator.clipboard.writeText(text ?? ""))
      .then(() => {
        setNotice("Pull request description copied");
        setTimeout(() => setNotice(null), 2500);
      })
      .catch((e: Error) => setError(e.message));

  // The button is always available; the requirements are checked on click. Ready completes
  // as before; a refusal opens the override dialog instead of landing in the banner.
  const complete = (force = false): void => {
    setCompleting(true);
    setError(null);
    client.changes
      .complete(ChangeId.make(id), force ? { force: true } : {})
      .then(({ change: updated, notes }) => {
        setChange(updated);
        setGeneration((g) => g + 1);
        setRefusal(null);
        forgetChange(key); // the change is over: the page's memory of it stops here
        // What its steps said — the overrides it completed with, an agent extension repointed
        // away from a checkout — as a removal's and a cancellation's are said.
        if (notes.length) setNotice(`Completed. ${notes.join("; ")}`);
      })
      .catch((e: unknown) => {
        const refusal = completionRefusal(e);
        if (refusal) {
          setRefusal(refusal);
          return;
        }
        // Where a started completion stopped is in the completion card, which reads it from
        // disk; this is only for a refusal before anything started.
        setError(failureMessage(e));
      })
      .finally(() => setCompleting(false));
  };

  // The cancel dialog's state: null when closed, otherwise what would be discarded — empty
  // until the server names it, one acknowledge like the completion dialog's per-reason ones.
  const [cancelWarning, setCancelWarning] = useState<string[] | null>(null);
  const [cancelAcked, setCancelAcked] = useState(false);

  /**
   * Abandon the change: the worktrees and the terminal go, and everything anyone else can see —
   * branches, pull requests, the ticket — is left alone and listed back to you. The first
   * click opens the dialog; confirming there runs it, and a 409 naming untracked files or
   * unpushed commits fills in the warning instead of a `window.confirm`.
   */
  const cancel = (force = false): void => {
    if (!force && cancelWarning === null) {
      setCancelWarning([]);
      setCancelAcked(false);
      return;
    }
    setCancelling(true);
    setError(null);
    client.changes
      .cancel(ChangeId.make(id), { force })
      .then(({ change: updated, notes = [], loose }) => {
        setChange(updated);
        setGeneration((g) => g + 1);
        onChanged();
        setCancelWarning(null);
        forgetChange(key); // the change is over: the page's memory of it stops here
        const said = [
          ...(notes.length ? [notes.join("; ")] : []),
          ...(loose.length ? [`Still open: ${loose.join("; ")}`] : []),
        ];
        if (said.length) setNotice(`Cancelled. ${said.join(". ")}`);
      })
      .catch((e: unknown) => {
        const needsForce = forceQuestion(e);
        // Untracked files, or commits nobody else has: worth one question, asked in the dialog,
        // naming what goes.
        if (needsForce) {
          setCancelWarning(needsForce);
          setCancelAcked(false);
          return;
        }
        setCancelWarning(null);
        setError(failureMessage(e));
      })
      .finally(() => setCancelling(false));
  };

  /**
   * Undo a cancellation: the change comes back in the phase it was cancelled from, its worktrees
   * are made again, and the work cancelling shelved is put back. What did not come back cleanly —
   * a checkout that failed, a shelf with conflicts — is said here; the shelf itself stays.
   */
  const reopen = (): void => {
    setReopening(true);
    setError(null);
    setNotice(null);
    client.changes
      .reopen(ChangeId.make(id))
      .then(({ change: updated, provision, restored }) => {
        setChange(updated);
        setGeneration((g) => g + 1);
        setAfter(provision);
        onChanged();
        const lines = restored.map(({ repository, outcome }) =>
          outcome._tag === "Applied"
            ? `${repository}: the shelved work is back`
            : outcome._tag === "Conflicts"
              ? `${repository}: the shelved work conflicts in ${outcome.files.join(", ")} — resolve it; the shelf is kept`
              : outcome._tag === "NotClean"
                ? `${repository}: the checkout has changes, so the shelf was not applied; apply it from the Files tab`
                : `${repository}: the shelf was not applied (${outcome.reason}); it is kept`,
        );
        setNotice(lines.length ? `Reopened. ${lines.join(" · ")}` : "Reopened.");
      })
      .catch((e: unknown) => setError(failureMessage(e)))
      .finally(() => setReopening(false));
  };

  /** A conflict means this page's snapshot is stale: re-read the record that won, so the next
   * click is decided on it rather than confusing the user with a second refusal. */
  const refetchAfterConflict = (e: unknown): void => {
    if (!isConflict(e)) return;
    client.changes
      .read(ChangeId.make(id))
      .then((reread) => {
        setChange(reread);
        // The cards and the completion poll are decided on the same snapshot: a conflict means
        // they are stale too.
        setGeneration((g) => g + 1);
      })
      .catch(() => {}); // the banner already says what happened
  };

  /** The name field's blur: a name the ticket suggested is not a fact — renaming it stops it
   * being refreshed from Jira, and clearing it hands the name back. */
  const commitRename = (next: string): void => {
    // An unavailable workspace has nowhere to write the name: hold it back and keep the draft
    // open (and editable again on recovery) rather than losing what was typed.
    if (blocked) return;
    setDraft(null);
    if (next === (change?.title ?? "")) return;
    client.changes
      .rename(ChangeId.make(id), { title: next })
      .then((updated) => {
        setChange(updated);
        onChanged();
      })
      .catch((e: unknown) => {
        setError(failureMessage(e));
        refetchAfterConflict(e);
      });
  };

  const moveToProject = (project: string | null): Promise<void> =>
    client.changes.rename(ChangeId.make(id), { project }).then((updated) => {
      setChange(updated);
      onChanged();
    });

  // One phase write at a time: a second click arrives with the snapshot the first is about to
  // replace, and would be refused for no reason the user can see.
  const [moving, setMoving] = useState(false);

  /** The state select: your own view of where the change stands. Leaving `Ideation` is where the
   * ticket moves, so the cards re-read the world afterwards — the Jira card would otherwise show
   * a ticket that has already moved. */
  const moveTo = (state: ChangeState): void => {
    // The select is disabled while blocked; this is the same rule at the handler, so a programmatic
    // or stale event cannot make the write.
    if (blocked || moving) return;
    setMoving(true);
    client.changes
      .rename(ChangeId.make(id), { state })
      .then((updated) => {
        setChange(updated);
        setGeneration((g) => g + 1);
        onChanged(); // the navigation column and the overview list states too
      })
      .catch((e: unknown) => {
        setError(failureMessage(e));
        refetchAfterConflict(e);
      })
      .finally(() => setMoving(false));
  };

  return {
    blocked,
    sourceGeneration,
    key,
    change,
    setChange,
    infos,
    tabs,
    widgets,
    completion,
    completing,
    cancelling,
    reopening,
    moving,
    error,
    notice,
    setNotice,
    after,
    draft,
    setDraft,
    generation,
    refusal,
    setRefusal,
    cancelWarning,
    setCancelWarning,
    cancelAcked,
    setCancelAcked,
    finished,
    saved,
    copyDescription,
    complete,
    cancel,
    reopen,
    commitRename,
    moveTo,
    moveToProject,
  };
}
