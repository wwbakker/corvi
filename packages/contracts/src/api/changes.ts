/** Wire schemas shared by the server routes and the browser client. */
import { Schema } from "effect";
import { RunnerTarget } from "../runners.ts";

import {
  BranchPlan,
  ChangePhase,
  CheckoutKind,
  CheckoutLocation,
  DirectoryName,
  RepositoryId,
} from "../changes.ts";

export const RepositoryViewSchema = Schema.Struct({
  repositoryId: RepositoryId,
  directoryName: DirectoryName,
  state: Schema.Literals(["Concept", "Active", "Archived"]),
  checkoutLocation: Schema.String,
  checkout: Schema.Union([
    Schema.TaggedStruct("Missing", {}),
    Schema.TaggedStruct("Present", {
      branch: Schema.optional(Schema.String),
      head: Schema.optional(Schema.String),
    }),
  ]),
});
export type RepositoryViewDto = typeof RepositoryViewSchema.Type;

/** What one provisioning target reported, shown after a create or a repository edit: the
 * integration, whether it worked, and the first error when it did not. */
export const ProvisionResultSchema = Schema.Struct({
  integration: Schema.String,
  ok: Schema.Boolean,
  error: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
});
export type ProvisionResultDto = typeof ProvisionResultSchema.Type;

/** What one repository's freshness step reported after a create, a repository edit or the
 * card's Fast-forward action: the checkout is advanced only by fast-forward, and everything else
 * says why it stands where it does. */
export const RefreshOutcomeSchema = Schema.Struct({
  repositoryId: RepositoryId,
  directoryName: DirectoryName,
  state: Schema.Literals(["advanced", "current", "left-alone", "fetch-failed", "none"]),
  detail: Schema.optional(Schema.String),
});
export type RefreshOutcomeDto = typeof RefreshOutcomeSchema.Type;

// --- The change record and the change page's reads -------------------------------------------

export const WidgetStateSchema = Schema.Literals(["ok", "pending", "warn", "none", "error"]);
export type WidgetStateDto = typeof WidgetStateSchema.Type;

/** Where a change stands. One vocabulary everywhere — record, code, and page (the phase names
 * were renamed in record format v2: "In Progress" is "Implementation", "Awaiting Review" is
 * "Verification"). */
export const ChangeStateSchema = ChangePhase;
export type ChangeStateDto = ChangePhase;

/** One repository's checkout spec: where it lives, which branch it uses, and the two branch
 * questions split apart — `base` is where a created branch starts, `target` is what a pull
 * request merges into. This shape is the record's `checkouts` entry, the create body's entry,
 * and the setRepos body's entry; one shape everywhere. */
export const CheckoutSpecSchema = Schema.Struct({
  path: Schema.String,
  location: CheckoutLocation,
  /** A `new` checkout as a worktree (absent) or a clone; see `CheckoutKind`. */
  kind: Schema.optional(CheckoutKind),
  branch: BranchPlan,
  base: Schema.optional(Schema.String),
  target: Schema.optional(Schema.String),
  /** The worker the checkout lives on now, by id, when that is not the server's own machine: its
   * *home*. Sessions that use it run there, and the server's copy is the last one handed over. */
  home: Schema.optional(Schema.String),
});
export type CheckoutSpecDto = typeof CheckoutSpecSchema.Type;

/** The change record: what change.json holds (record format `FORMAT_VERSION`), what the store
 * decodes, and what the routes serve. Decode keeps unknown keys (the shared decode-then-merge at
 * the decode sites): a record carries whatever wrote it, so rewriting one must not drop
 * fields. */
export const ChangeWireSchema = Schema.Struct({
  id: Schema.String,
  branch: Schema.String,
  /** This change's checkouts, one spec per source repository. */
  checkouts: Schema.optional(Schema.mutable(Schema.Array(CheckoutSpecSchema))),
  workspace: Schema.optional(Schema.String),
  extensions: Schema.optional(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown))),
  title: Schema.optional(Schema.String),
  titleEdited: Schema.optional(Schema.Boolean),
  state: Schema.optional(ChangeStateSchema),
  createdAt: Schema.String,
  completedAt: Schema.optional(Schema.String),
  /** The phase a cancelled change was cancelled from: what reopening returns it to. */
  cancelledFrom: Schema.optional(ChangeStateSchema),
  /** When the change first left `Ideation`: the moment its work — and its ticket's start move —
   * began. The Jira start move runs once per change, so returning to `Ideation` and leaving again
   * neither reassigns the ticket nor drags an advanced one backwards. For records written
   * before this field existed, the value is stamped on the first edit that writes one for the
   * change outside `Ideation`, so it is an approximate work-started fact, not an exact one. */
  startedAt: Schema.optional(Schema.String),
  /** How many times the record has been written; absent on records written before revisioning,
   * which count as 0. Used for the lifecycle's optimistic concurrency check. */
  revision: Schema.optional(Schema.Number),
  /** The harness profile this change's user panes start, as a discovery key
   * (`workspace:review-env`). Absent means the workspace default, then the global default, then the
   * built-in `pi`. */
  userHarnessProfile: Schema.optional(Schema.String),
  /** The harness profile a new subagent starts when its own profile does not name one, as a
   * discovery key. Absent means the workspace default, then the global default, then the built-in
   * `pi`. */
  subagentHarnessProfile: Schema.optional(Schema.String),
  /** Where this change's terminals run, over the workspace's and the global setting: a worker and
   * a backend, field by field. Absent means what the workspace says. */
  runner: Schema.optional(RunnerTarget),
  /** The record format's version. A record without it is read as the current shape; a record
   * from a newer Corvi is read best-effort and never written. */
  formatVersion: Schema.optional(Schema.Number),
});
export type ChangeWireDto = typeof ChangeWireSchema.Type;

/** One fact on the overview's card: a coloured dot and a phrase. */
export const SummaryFactSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  state: Schema.optional(WidgetStateSchema),
});
export type SummaryFactDto = typeof SummaryFactSchema.Type;

/** The overview's card: the core's terminal fact plus what the integrations add, and the worst
 * verdict among them. */
export const ChangeSummarySchema = Schema.Struct({
  facts: Schema.mutable(Schema.Array(SummaryFactSchema)),
  state: WidgetStateSchema,
});
export type ChangeSummaryDto = typeof ChangeSummarySchema.Type;

/** One server-drawn card of a change: what the dashboard fetches to know what to render. */
export const CardInfoSchema = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  perRepo: Schema.Boolean,
  column: Schema.Literals(["left", "right"]),
  /** The card declares an editor (`Card.editable`); the editor itself is client code. */
  editable: Schema.optional(Schema.Boolean),
});
export type CardInfoDto = typeof CardInfoSchema.Type;

export const ChangeTabInfoSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  extension: Schema.String,
  /** The tab's `ChangeTab.layout`; absent is `split`. */
  layout: Schema.optional(Schema.Literals(["split", "full"])),
});
export type ChangeTabInfoDto = typeof ChangeTabInfoSchema.Type;

export const ChangeTabsResponseSchema = Schema.Struct({
  tabs: Schema.mutable(Schema.Array(ChangeTabInfoSchema)),
});
export type ChangeTabsResponseDto = typeof ChangeTabsResponseSchema.Type;

export const WidgetInfoSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  extension: Schema.String,
  column: Schema.optional(Schema.Literals(["left", "right"])),
});
export type WidgetInfoDto = typeof WidgetInfoSchema.Type;

export const ChangeWidgetsResponseSchema = Schema.Struct({
  widgets: Schema.mutable(Schema.Array(WidgetInfoSchema)),
});
export type ChangeWidgetsResponseDto = typeof ChangeWidgetsResponseSchema.Type;

export const RepoStateSchema = Schema.Struct({
  path: Schema.String,
  location: CheckoutLocation,
  kind: Schema.optional(CheckoutKind),
  branch: BranchPlan,
  base: Schema.optional(Schema.String),
  target: Schema.optional(Schema.String),
  name: Schema.String,
  unsafe: Schema.optional(Schema.Struct({ kind: Schema.String, text: Schema.String })),
});
export type RepoStateDto = typeof RepoStateSchema.Type;

/** A sidecar read or written as text (a pull-request description): absent is a missing
 * document, not a malformed one. */
export const TextSchema = Schema.Struct({ text: Schema.optional(Schema.String) });
export type TextDto = typeof TextSchema.Type;

/** The plan document: its text and the revision that text had. An edit is based on a revision,
 * so a save against a file that changed underneath is refused instead of overwriting it. */
export const PlanDocSchema = Schema.Struct({ text: Schema.String, revision: Schema.String });
export type PlanDocDto = typeof PlanDocSchema.Type;

/** A plan write: the new text and the revision it was edited from. An absent `baseRevision`
 * writes unconditionally — creation and a deliberate "overwrite" know what they are doing. */
export const PlanWriteBodySchema = Schema.Struct({
  text: Schema.optional(Schema.String),
  baseRevision: Schema.optional(Schema.String),
});
export type PlanWriteBodyDto = typeof PlanWriteBodySchema.Type;
