/** App-update and completion readiness wire schemas. */
import { Schema } from "effect";
import { OperationProgressSchema } from "./widgets.ts";

// --- Updating the app itself -----------------------------------------------------------------------

/** One commit the remote has and this checkout has not, as the update dialog lists them. */
export const IncomingCommitSchema = Schema.Struct({
  sha: Schema.String,
  subject: Schema.String,
  /** The forge's page for the commit, when the remote lives at one that can be linked to. */
  url: Schema.optional(Schema.String),
});
export type IncomingCommitDto = typeof IncomingCommitSchema.Type;

/** One worktree of the Corvi repository that the installed app can switch to or reinstall from. */
export const AppWorktreeSchema = Schema.Struct({
  path: Schema.String,
  /** The local branch checked out in this worktree; absent for a detached HEAD. */
  branch: Schema.optional(Schema.String),
  /** Short or full HEAD commit sha when known. */
  head: Schema.optional(Schema.String),
  /** True for the repository's main checkout (the first worktree git reports). */
  main: Schema.Boolean,
  /** True for the worktree the running app is currently serving from. */
  current: Schema.Boolean,
});
export type AppWorktreeDto = typeof AppWorktreeSchema.Type;

/** Request body for `POST /api/app/update/install`: install the app from a chosen worktree. */
export const InstallWorktreeRequestSchema = Schema.Struct({
  path: Schema.String,
  /** Whether to also repoint already-installed global agent extensions to this worktree. */
  extensions: Schema.optional(Schema.Boolean),
});
export type InstallWorktreeRequestDto = typeof InstallWorktreeRequestSchema.Type;

/** What the app knows about updating itself: whether it can, what is new, why taking the update
 * is refused right now, and where a running or stopped update got to. */
export const AppUpdateStatusSchema = Schema.Struct({
  /** Whether the app can update itself at all (the installed app, its default branch, tooling). */
  eligible: Schema.Boolean,
  /** Why it cannot, when it cannot. */
  reason: Schema.optional(Schema.String),
  /** When the last check ran. A status read costs no network call; the check has its own cadence. */
  checkedAt: Schema.optional(Schema.String),
  /** How many commits the upstream has that this checkout does not. */
  behind: Schema.Number,
  commits: Schema.mutable(Schema.Array(IncomingCommitSchema)),
  /** The forge's compare page for this update, when the remote lives at one that can be linked to. */
  compareUrl: Schema.optional(Schema.String),
  /** Why the update is refused while one exists (uncommitted work, commits that were never pushed). */
  refusal: Schema.optional(Schema.String),
  /** The running or last update, when one ran; read from its journal. */
  progress: Schema.NullOr(OperationProgressSchema),
  /** An update finished in this running app: the new code lands when the app restarts. False
   * again after the restart, however old the journal it finished is. */
  restartPending: Schema.Boolean,
  /** Worktrees of the Corvi repository available to install from (present when running as the
   * installed app from a git checkout with git and bun on PATH). */
  worktrees: Schema.optional(Schema.mutable(Schema.Array(AppWorktreeSchema))),
  /** Global agent extensions currently installed as Corvi symlinks (e.g. `opencode`, `antigravity`). */
  installedExtensions: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  /** When the current or last journaled run was a worktree install, which worktree it targeted. */
  installingWorktree: Schema.optional(Schema.String),
  /** When the current or last journaled run was a worktree install, whether it included extensions. */
  installingExtensions: Schema.optional(Schema.Boolean),
});
export type AppUpdateStatusDto = typeof AppUpdateStatusSchema.Type;

export const CompletionReasonSchema = Schema.Struct({
  text: Schema.String,
  kind: Schema.Literals(["forceable", "hard"]),
});
export type CompletionReasonDto = typeof CompletionReasonSchema.Type;

/** Whether a change can be completed right now: what blocks it, tagged, and what would merge. */
export const CompletionSchema = Schema.Struct({
  ready: Schema.Boolean,
  reasons: Schema.mutable(Schema.Array(Schema.String)),
  tagged: Schema.mutable(Schema.Array(CompletionReasonSchema)),
  toMerge: Schema.mutable(Schema.Array(Schema.Struct({ repo: Schema.String, number: Schema.Number }))),
});
export type CompletionDto = typeof CompletionSchema.Type;
