import { CHANGE_STATES, IDEATION, isIdeation, type Change, type ChangeState } from "../domain/change.ts";
import { makeCorviClient } from "@corvi/client";
import type {
  Completion,
  CompletionProgress,
  CompletionReason,
  CompletionRefusal,
  CompletionStep,
  ProvisionResult,
} from "../domain/change.ts";
import type { RefreshOutcomeDto } from "@corvi/contracts/api";
import type { Widget, WidgetItem } from "../domain/widget.ts";
import type { Entry } from "../workspace/model.ts";

export type {
  Change,
  ChangeState,
  Completion,
  CompletionProgress,
  CompletionReason,
  CompletionRefusal,
  CompletionStep,
  ProvisionResult,
  Widget,
  WidgetItem,
  Entry,
};
export { CHANGE_STATES, IDEATION, isIdeation };
export type Listing = { path: string; entries: Entry[] };
export type CardInfo = {
  name: string;
  title: string;
  perRepo: boolean;
  column: "left" | "right";
  /** The card's client half ships an editor; the page draws the pencil for it. */
  editable?: boolean;
};
export type RepoItems = { items: WidgetItem[] };
export type RepoState = {
  path: string;
  name: string;
  location: "new" | "original";
  /** A `new` checkout as a clone or a worktree; none is a worktree. */
  kind?: "worktree" | "clone";
  branch: { kind: "change" } | { kind: "current" } | { kind: "existing"; name: string };
  base?: string;
  target?: string;
  unsafe?: { kind: string; text: string };
};

/** A repository chosen for a change: where its checkout lives, which branch it uses, and what
 * that branch starts from and merges into. */
export type Selection = {
  path: string;
  location: "new" | "original";
  /** A `new` checkout as a clone or a worktree; none is a worktree. */
  kind?: "worktree" | "clone";
  branch: { kind: "change" } | { kind: "current" } | { kind: "existing"; name: string };
  base?: string;
  target?: string;
};

export type Branches = { branches: string[]; default?: string };

export type Created = {
  change: Change;
  provision: ProvisionResult[];
  /** What each repository's freshness step did; the rows and the journal carry the words. */
  refresh: RefreshOutcomeDto[];
};

/** A card's editor saved: the change as the write returned it, with what its checkouts reported
 * when the edit provisioned any and what its removals said. One type from the editor to the page,
 * so nothing in between can drop an argument. */
export type CardSaved = (
  change: Change,
  provision?: readonly ProvisionResult[],
  notes?: readonly string[],
) => void;

/** A completed change and the notes from its own completion steps. */
export type Completed = { change: Change; notes: string[] };

/** A cancelled change, the notes from its own steps (absent from a server from before them), and
 * what cancelling deliberately left behind. */
export type Cancelled = { change: Change; notes?: readonly string[]; loose: string[] };

/** A request cancelled because its card went away is not an error worth showing. */
/** Whether a failure is an aborted request — directly, or wrapped by the transport, which turns
 * every fetch failure (an AbortError included) into a `ClientError` whose `cause` is the original. */
export const aborted = (e: unknown): boolean => {
  const seen = new Set<unknown>();
  let current: unknown = e;
  while (current instanceof Error && !seen.has(current)) {
    if (current.name === "AbortError") return true;
    seen.add(current);
    current = current.cause;
  }
  return false;
};

/** One typed client for the page, relative to the origin that served it: the named operations,
 * by domain, that the change page and the overview use. */
export const apiClient = makeCorviClient({ baseUrl: "" });
