/** Terminals, wizard steps, pages, and directory browser wire schemas. */
import { BackendKind } from "../runners.ts";
import { Schema } from "effect";

import { HarnessId } from "../transcripts.ts";

// --- Terminals, wizard steps, pages, and the directory browser -------------------------------------

/** Why an agent waits: its turn is `done`, or it is blocked on your `input`. */
export const AttentionReasonSchema = Schema.Literals(["done", "input"]);

/** A session an agent has open in one of a window's panes: the harness it belongs to, and the id that
 * harness resumes it by. */
export const OpenAgentSessionSchema = Schema.Struct({
  pane: Schema.String,
  harness: HarnessId,
  sessionId: Schema.String,
});

export const TerminalWindowSchema = Schema.Struct({
  index: Schema.Number,
  id: Schema.String,
  label: Schema.String,
  /** The name you gave the window, when you gave one; `label` is what is shown. */
  title: Schema.optional(Schema.String),
  detail: Schema.String,
  icon: Schema.optional(Schema.String),
  state: Schema.optional(Schema.Literals(["ok", "idle"])),
  attention: Schema.Boolean,
  /** Why it wants the user, when the agent said: its turn is `done`, or it needs your `input`. */
  attentionReason: Schema.optional(AttentionReasonSchema),
  note: Schema.optional(Schema.String),
  /** Whether something still runs in any of its panes; Close asks first when it does. */
  busy: Schema.optional(Schema.Boolean),
  active: Schema.Boolean,
  activity: Schema.Boolean,
  /** The window's pane session ids, in order; each is a host session the page can attach to. */
  panes: Schema.Array(Schema.String),
  /** The focused pane's session id. */
  activePane: Schema.String,
  /** The harness profile key this window's environment belongs to, when it has one. */
  harness: Schema.optional(Schema.String),
  /** The full directory the active pane's shell is in now. */
  cwd: Schema.optional(Schema.String),
  /** Where that directory is as the page shows it: change-relative inside the change, absolute
   * outside it. */
  where: Schema.optional(Schema.String),
  /** The agent sessions open in its panes, as far as their reporters said. */
  agentSessions: Schema.optional(Schema.Array(OpenAgentSessionSchema)),
  /** Where the window runs, when that is not this machine itself. */
  runner: Schema.optional(
    Schema.Struct({
      worker: Schema.String,
      machine: Schema.optional(Schema.String),
      backend: BackendKind,
      container: Schema.optional(Schema.String),
    }),
  ),
  /** Its worker cannot be reached now: what the window holds is unknown, not gone. */
  unreachable: Schema.optional(Schema.Boolean),
});
export type TerminalWindowDto = typeof TerminalWindowSchema.Type;

/** Every change's windows, keyed by change id: one read for the navigation's terminals. */
export const TerminalsResponseSchema = Schema.Record(
  Schema.String,
  Schema.mutableKey(Schema.mutable(Schema.Array(TerminalWindowSchema))),
);
export type TerminalsResponseDto = typeof TerminalsResponseSchema.Type;

/** What a pane shows, as text: one string a row, without trailing spaces or the blank rows below
 * the last one drawn. For an ended pane, what it last showed. */
export const TerminalScreenSchema = Schema.Struct({
  /** The pane's session id. */
  pane: Schema.String,
  /** The window the pane is (or was) in. */
  window: Schema.String,
  cols: Schema.Number,
  rows: Schema.Number,
  /** The rows just above the screen, oldest first: at most as many as were asked for. */
  scrollback: Schema.Array(Schema.String),
  screen: Schema.Array(Schema.String),
  /** How many rows there are above the screen, read or not. */
  scrollbackRows: Schema.Number,
  /** How the pane's session ended, when it has. */
  ended: Schema.optionalKey(
    Schema.Struct({
      at: Schema.optionalKey(Schema.String),
      exitCode: Schema.optionalKey(Schema.Number),
      signal: Schema.optionalKey(Schema.Number),
    }),
  ),
});
export type TerminalScreenDto = typeof TerminalScreenSchema.Type;

export const UrlSchema = Schema.Struct({ url: Schema.String });
export type UrlDto = typeof UrlSchema.Type;

/** A file dropped or pasted into a terminal, as the server stored it: the absolute path on the
 * machine the change's ptys run on, which is what the page pastes into the terminal. */
export const TerminalAttachmentSchema = Schema.Struct({ path: Schema.String });
export type TerminalAttachmentDto = typeof TerminalAttachmentSchema.Type;

/** The identity a terminal host records when it starts, and what this server asks for: provenance
 * (checkout, build) and the one compatibility fact (protocol). */
export const HostIdentitySchema = Schema.Struct({
  checkout: Schema.String,
  buildId: Schema.String,
  protocol: Schema.Number,
});
export type HostIdentityDto = typeof HostIdentitySchema.Type;

/** One way a running host is not the one this server would have started. `theirs` is what the host
 * recorded and `ours` what this server asks for; a protocol reads as its number. */
export const HostMismatchSchema = Schema.Struct({
  kind: Schema.Literals(["checkout", "build", "protocol"]),
  theirs: Schema.Union([Schema.String, Schema.Number]),
  ours: Schema.Union([Schema.String, Schema.Number]),
});
export type HostMismatchDto = typeof HostMismatchSchema.Type;

/** The terminal host as this server sees it. `sessions` is present only while the host is not
 * ours — the counts are what a restart would end. */
export const HostStatusSchema = Schema.Struct({
  running: Schema.Boolean,
  identity: Schema.NullOr(HostIdentitySchema),
  stale: Schema.Array(HostMismatchSchema),
  sessions: Schema.optional(Schema.Struct({ live: Schema.Number, working: Schema.Number })),
});
export type HostStatusDto = typeof HostStatusSchema.Type;

/** An agent status for one host session, set by the CLI/HTTP reporter transport. The session and
 * its incarnation come from the pty environment (`CORVI_SESSION_ID`/`CORVI_SESSION_INCARNATION`). */
export const TerminalStatusSchema = Schema.Struct({
  sessionId: Schema.String,
  incarnation: Schema.Number,
  status: Schema.Literals(["working", "waiting", "clear"]),
  /** Why a `waiting` session waits: its turn is `done`, or it needs your `input`. */
  reason: Schema.optional(AttentionReasonSchema),
  name: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(120)))),
  sessionName: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(120)))),
  /** The harness's own id of the session it has open: what it resumes that session by. */
  agentSession: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(200)))),
  message: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(400)))),
  /** Waiting on a prompt the user has to answer (a permission prompt), not at the end of a turn. */
  blocked: Schema.optional(Schema.Boolean),
});
export type TerminalStatusDto = typeof TerminalStatusSchema.Type;

export const TerminalStatusResponseSchema = Schema.Struct({ ok: Schema.Boolean });
export type TerminalStatusResponseDto = typeof TerminalStatusResponseSchema.Type;

export const WizardStepInfoSchema = Schema.Struct({
  id: Schema.String,
  extension: Schema.String,
  title: Schema.String,
  phase: Schema.Literals(["issue", "repos"]),
});
export type WizardStepInfoDto = typeof WizardStepInfoSchema.Type;

export const WizardResponseSchema = Schema.Struct({
  steps: Schema.mutable(Schema.Array(WizardStepInfoSchema)),
  /** The plan template in effect for the asked workspace: the wizard's plan editor opens on
   * it. Literal Markdown; the empty string means "start empty". */
  planTemplate: Schema.String,
  /** The workflow templates a new change here can start from, and the one picked unless the
   * wizard says otherwise (`defaultWorkflow`; the empty string means none). Optional: a remote
   * server from before workflows answers without them, and its wizard offers none. */
  workflows: Schema.optionalKey(
    Schema.Array(Schema.Struct({ key: Schema.String, id: Schema.String, label: Schema.String })),
  ),
  defaultWorkflow: Schema.optionalKey(Schema.String),
});
export type WizardResponseDto = typeof WizardResponseSchema.Type;

export const PageInfoSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  extension: Schema.String,
  /** The page has nothing to show now. Absent when the page does not say, or when the server is a
   * remote one from before it could: the page is then offered. */
  empty: Schema.optional(Schema.Boolean),
});
export type PageInfoDto = typeof PageInfoSchema.Type;

export const PagesResponseSchema = Schema.Struct({
  pages: Schema.mutable(Schema.Array(PageInfoSchema)),
});
export type PagesResponseDto = typeof PagesResponseSchema.Type;

/** One directory in the repository browser. */
export const DirectoryEntrySchema = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  isRepo: Schema.Boolean,
});
export type DirectoryEntryDto = typeof DirectoryEntrySchema.Type;

export const DirectoryListingSchema = Schema.Struct({
  path: Schema.String,
  entries: Schema.mutable(Schema.Array(DirectoryEntrySchema)),
});
export type DirectoryListingDto = typeof DirectoryListingSchema.Type;

/** The repositories the context's changes have used, most recently active change first (created,
 * started or finished, whichever is latest): the browser's shortcut to the ones worked on time and
 * again. Every entry is a repository that still exists. */
export const RecentRepositoriesSchema = Schema.Struct({
  entries: Schema.Array(DirectoryEntrySchema),
});
export type RecentRepositoriesDto = typeof RecentRepositoriesSchema.Type;

/** The query a listing request may name: an explicit path, a context's start directory, and
 * whether dot-directories are wanted. */
export type DirectoryListingSpec = {
  readonly path?: string;
  readonly workspace?: string;
  readonly hidden?: boolean;
};

export const BranchesSchema = Schema.Struct({
  branches: Schema.mutable(Schema.Array(Schema.String)),
  default: Schema.optional(Schema.String),
});
export type BranchesDto = typeof BranchesSchema.Type;
