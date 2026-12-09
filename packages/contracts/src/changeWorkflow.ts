/** A change's workflow on the wire: the graph of steps a change works through, where it stands,
 * and how it got there — plus the reusable workflow templates and workflow steps it is built
 * from.
 *
 * Vocabulary: a **workflow** is always one change's own copy (`<change>/workflow.yaml`), edited
 * while the change runs. **Workflow templates** and **workflow steps** are the generic, reusable
 * files a workflow is copied from; changing one never changes a workflow already copied. */
import { Schema } from "effect";

/** Who may finish a step: an agent step is finished by the agent or the user, a user step only by
 * the user. */
export const WorkflowStepKind = Schema.Literals(["agent", "user"]);
export type WorkflowStepKind = typeof WorkflowStepKind.Type;

/** Who did something to a workflow: calls through the CLI or MCP are the agent's, the page's are
 * the user's. */
export const WorkflowActor = Schema.Literals(["agent", "user"]);
export type WorkflowActor = typeof WorkflowActor.Type;

/** Where a step sits on the canvas, so a layout survives a round trip through the file. */
export const WorkflowPositionSchema = Schema.Struct({ x: Schema.Number, y: Schema.Number });
export type WorkflowPosition = typeof WorkflowPositionSchema.Type;

/** The phases a step may put the change in on arrival: the working ones. Finishing and cancelling
 * a change are the change's own commands, never a side effect of a workflow move. */
export const WorkflowStepPhase = Schema.Literals(["Ideation", "Implementation", "Verification", "Blocked"]);
export type WorkflowStepPhase = typeof WorkflowStepPhase.Type;

export const WorkflowStepSchema = Schema.Struct({
  /** Unique within the workflow; what edges, the pointer and the history name. */
  id: Schema.String,
  /** The workflow step file (by id) this step is. In a workflow template it is a reference: the
   * file holds only `id`, `step` and `position`, and the rest is read from the step file. In a
   * change's workflow it records where the copy came from; the fields beside it are the copy. */
  step: Schema.optionalKey(Schema.String),
  /** A block: the workflow template (by id) this step stands for. Only in a workflow template, whose
   * file then holds only `id`, `workflow` and `position`; attaching it copies that template's steps
   * in, so a change's workflow never has one. */
  workflow: Schema.optionalKey(Schema.String),
  /** The entry of the definition's `blocks` this step was copied in with. */
  block: Schema.optionalKey(Schema.String),
  label: Schema.String,
  kind: WorkflowStepKind,
  /** Halt before entering: arriving here waits for the user to say continue. */
  halt: Schema.Boolean,
  /** The change's phase while the workflow is at this step: arriving here (a finished step's
   * move, a jump, an attach) moves the change to it. Absent leaves the phase alone. */
  phase: Schema.optionalKey(WorkflowStepPhase),
  /** The results the step can finish with (`approved`, `changes-requested`); its edges say where each
   * leads. Absent is a step whose results are only what its edges name. */
  outcomes: Schema.optionalKey(Schema.Array(Schema.String)),
  /** What to do in this step and when it is done; placeholders (`{id}`, `{plan}`, …) are filled
   * when the step is read. */
  instructions: Schema.String,
  position: WorkflowPositionSchema,
});
export type WorkflowStep = typeof WorkflowStepSchema.Type;

/** Where an outcome of a step leads. With several edges out of one step each names its outcome, and
 * finishing the step means picking one; a single edge without a name is taken by every outcome. Two
 * outcomes may lead to the same step, or both to the end. An edge without `to` ends the workflow:
 * a review that loops back on `changes-requested` and ends on `approved`. */
export const WorkflowEdgeSchema = Schema.Struct({
  from: Schema.String,
  to: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.String),
});
export type WorkflowEdge = typeof WorkflowEdgeSchema.Type;

/** Steps that were copied in together from another workflow template, and what it said of them all.
 * The steps name it (`block`); a block copied in with another one names that one the same way. */
export const WorkflowBlockSchema = Schema.Struct({
  /** Unique among the definition's blocks, and the prefix of its steps' ids (`build.plan`). */
  id: Schema.String,
  /** The workflow template it was copied from, by id. */
  workflow: Schema.String,
  label: Schema.String,
  /** That template's own instructions: they apply to this block's steps. */
  instructions: Schema.String,
  block: Schema.optionalKey(Schema.String),
});
export type WorkflowBlock = typeof WorkflowBlockSchema.Type;

/** Where the agent of a workflow's change asks its questions. `corvi`: through its `inbox` tool,
 * answered on the Questions page while it works on its own recommendations. `harness`: in its own
 * terminal, as a harness does unasked. */
export const WorkflowQuestions = Schema.Literals(["corvi", "harness"]);
export type WorkflowQuestions = typeof WorkflowQuestions.Type;

/** The graph itself: what a workflow template holds, and what a change's workflow copies. */
export const WorkflowDefinitionSchema = Schema.Struct({
  label: Schema.String,
  /** Instructions for every step, read once with the overview ("commit between steps"). */
  instructions: Schema.String,
  /** Where the agent's questions go. Absent is `harness`. */
  questions: Schema.optionalKey(WorkflowQuestions),
  /** The step a fresh workflow starts at. */
  start: Schema.String,
  steps: Schema.Array(WorkflowStepSchema),
  edges: Schema.Array(WorkflowEdgeSchema),
  /** The blocks whose steps are written out among `steps`. Absent is none. */
  blocks: Schema.optionalKey(Schema.Array(WorkflowBlockSchema)),
});
export type WorkflowDefinition = typeof WorkflowDefinitionSchema.Type;

/** `running`: the current step is being worked on. `waiting`: the workflow arrived at a step
 * that halts, and waits for the user to say continue. `finished`: an end step was finished. */
export const WorkflowStatus = Schema.Literals(["running", "waiting", "finished"]);
export type WorkflowStatus = typeof WorkflowStatus.Type;

/** One thing that happened to the pointer. `done` finished `step` (with its `outcome` and
 * `note`) and moved to `to`; `proceed` released the halt on `step`; `jump` moved the pointer to
 * `step` by hand; `start` is the workflow being attached at `step`. */
export const WorkflowEventKind = Schema.Literals(["start", "done", "proceed", "jump"]);
export type WorkflowEventKind = typeof WorkflowEventKind.Type;

export const WorkflowHistoryEntrySchema = Schema.Struct({
  event: WorkflowEventKind,
  step: Schema.String,
  to: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
  by: WorkflowActor,
  at: Schema.String,
});
export type WorkflowHistoryEntry = typeof WorkflowHistoryEntrySchema.Type;

/** A change's own workflow: the copied graph, the pointer, and the append-only history. */
export const ChangeWorkflowSchema = Schema.Struct({
  ...WorkflowDefinitionSchema.fields,
  /** The template it was copied from, by id, for the page's "from template" line. */
  template: Schema.optionalKey(Schema.String),
  current: Schema.String,
  status: WorkflowStatus,
  /** Off while the user works on the change by hand: it keeps its pointer, status and history,
   * but nobody follows it — `done` and `proceed` are refused until it is turned on again. */
  active: Schema.Boolean,
  history: Schema.Array(WorkflowHistoryEntrySchema),
});
export type ChangeWorkflow = typeof ChangeWorkflowSchema.Type;

/** What `GET …/workflow` answers. A change without one is `workflow: null`; a file that does not
 * parse is `problems` (and no workflow), shown where it can be fixed. `revision` names the text it
 * was read from, so a whole-file write can be refused when the file moved underneath it. */
export const ChangeWorkflowResponseSchema = Schema.Struct({
  workflow: Schema.NullOr(ChangeWorkflowSchema),
  /** The file as it is on disk (`workflow export`, the page's source view). */
  text: Schema.String,
  revision: Schema.String,
  problems: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Steps no edge from the start reaches: worth a look, not an error. */
  warnings: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ChangeWorkflowResponseDto = typeof ChangeWorkflowResponseSchema.Type;

/** One edit or move of a change's workflow. Every surface — the page, the CLI, MCP — sends one of
 * these, and the server applies it to the file as it is now, so two edits cannot overwrite each
 * other. */
export const WorkflowOperationSchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("done"),
    outcome: Schema.optionalKey(Schema.String),
    note: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ op: Schema.Literal("proceed") }),
  Schema.Struct({ op: Schema.Literal("jump"), step: Schema.String }),
  Schema.Struct({ op: Schema.Literal("halt"), step: Schema.String, on: Schema.Boolean }),
  /** Turn the workflow on or off; off keeps it as it is, unfollowed. */
  Schema.Struct({ op: Schema.Literal("active"), on: Schema.Boolean }),
  /** Copy a workflow step (by its key or id) into the workflow, optionally right after a step. */
  Schema.Struct({
    op: Schema.Literal("add"),
    template: Schema.String,
    after: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ op: Schema.Literal("remove"), step: Schema.String }),
  /** Without `to`, the edge ends the workflow. A step that lists its outcomes gets a new name added. */
  Schema.Struct({
    op: Schema.Literal("connect"),
    from: Schema.String,
    to: Schema.optionalKey(Schema.String),
    outcome: Schema.optionalKey(Schema.String),
  }),
  /** Remove the edge to `to`, or the edge with `outcome` (an ending edge has no `to`). */
  Schema.Struct({
    op: Schema.Literal("disconnect"),
    from: Schema.String,
    to: Schema.optionalKey(Schema.String),
    outcome: Schema.optionalKey(Schema.String),
  }),
  /** The workflow's own instructions without `step`, one step's with it. */
  Schema.Struct({
    op: Schema.Literal("instructions"),
    step: Schema.optionalKey(Schema.String),
    text: Schema.String,
  }),
]);
export type WorkflowOperationDto = typeof WorkflowOperationSchema.Type;

export const WorkflowOperationRequestSchema = Schema.Struct({
  operation: WorkflowOperationSchema,
  /** Who asked: the page sends `user`, the CLI and MCP `agent`. A user step refuses an agent. */
  by: WorkflowActor,
});
export type WorkflowOperationRequestDto = typeof WorkflowOperationRequestSchema.Type;

/** Why an operation was not applied, for a surface that acts on the reason (the CLI adds where a
 * note goes to an `unknown-outcome`): the words are in the message beside it. `invalid` is an edit
 * that would leave a workflow nobody can follow, and whatever has no reason of its own. */
export const WorkflowRefusalReason = Schema.Literals([
  "finished",
  "off",
  "halted",
  "user-step",
  "needs-outcome",
  "unknown-outcome",
  "not-halted",
  "unknown-step",
  "invalid",
]);
export type WorkflowRefusalReason = typeof WorkflowRefusalReason.Type;

/** The body of the 400 a refused operation or whole-file write answers. */
export const WorkflowRefusalSchema = Schema.Struct({
  error: Schema.String,
  reason: WorkflowRefusalReason,
});
export type WorkflowRefusalDto = typeof WorkflowRefusalSchema.Type;

/** Replace the whole file (the page's editor, `workflow import`). `revision` is the one the
 * writer read; a file that moved since is refused rather than overwritten. */
export const WorkflowWriteRequestSchema = Schema.Struct({
  text: Schema.String,
  revision: Schema.optionalKey(Schema.String),
});
export type WorkflowWriteRequestDto = typeof WorkflowWriteRequestSchema.Type;

export const WorkflowAttachRequestSchema = Schema.Struct({
  /** A workflow template's key (`global:feature`) or id (`feature`). */
  template: Schema.String,
  /** Who attached it, for the history's `start`: the page is the user, the CLI and MCP the agent. */
  by: Schema.optionalKey(WorkflowActor),
});
export type WorkflowAttachRequestDto = typeof WorkflowAttachRequestSchema.Type;

export const WorkflowSaveAsRequestSchema = Schema.Struct({
  /** The new file's id: its filename without `.yaml` (a template) or `.md` (a step). */
  id: Schema.String,
  /** One step of the workflow to save as a workflow step, in place of the whole graph as a
   * workflow template. */
  step: Schema.optionalKey(Schema.String),
  scope: Schema.Literals(["global", "workspace", "repository"]),
  /** The workspace for `workspace`; defaults to the change's own. */
  workspace: Schema.optionalKey(Schema.String),
  /** The checkout's repository name for `repository`. */
  repository: Schema.optionalKey(Schema.String),
  /** Replace a workflow step file of that id: every template pointing to it then reads the new
   * one. Without it an existing step file is a conflict. */
  overwrite: Schema.optionalKey(Schema.Boolean),
});
export type WorkflowSaveAsRequestDto = typeof WorkflowSaveAsRequestSchema.Type;

/** What an agent reads: the whole workflow once (`overview`), or the step it is at (`step`). The
 * text is filled with the change's facts already. */
export const WorkflowGuideSchema = Schema.Struct({
  text: Schema.String,
  workflow: Schema.NullOr(ChangeWorkflowSchema),
});
export type WorkflowGuideDto = typeof WorkflowGuideSchema.Type;

/** Where a workflow template or step file was found: the same four scopes as actions. */
export const WorkflowFileSource = Schema.Literals(["builtin", "global", "workspace", "repository"]);
export type WorkflowFileSource = typeof WorkflowFileSource.Type;

/** One workflow template a change can attach, as its scopes resolve. */
export const WorkflowTemplateSummarySchema = Schema.Struct({
  key: Schema.String,
  id: Schema.String,
  label: Schema.String,
  source: WorkflowFileSource,
  sourceLabel: Schema.optionalKey(Schema.String),
});
export type WorkflowTemplateSummaryDto = typeof WorkflowTemplateSummarySchema.Type;

/** One workflow step as the toolbox offers it: everything a dropped copy needs. */
export const WorkflowStepTemplateSchema = Schema.Struct({
  key: Schema.String,
  id: Schema.String,
  label: Schema.String,
  kind: WorkflowStepKind,
  halt: Schema.Boolean,
  phase: Schema.optionalKey(WorkflowStepPhase),
  outcomes: Schema.optionalKey(Schema.Array(Schema.String)),
  instructions: Schema.String,
  source: WorkflowFileSource,
  sourceLabel: Schema.optionalKey(Schema.String),
});
export type WorkflowStepTemplateDto = typeof WorkflowStepTemplateSchema.Type;

export const WorkflowLibrarySchema = Schema.Struct({
  templates: Schema.Array(WorkflowTemplateSummarySchema),
  steps: Schema.Array(WorkflowStepTemplateSchema),
  /** The workspace a `workspace`-scoped save of this change writes to: its own, or the default
   * when its record names none. */
  workspace: Schema.String,
});
export type WorkflowLibraryDto = typeof WorkflowLibrarySchema.Type;

/** What a save-as answers: the key of the file written (`global:mine`), and the library after it. */
export const WorkflowSavedSchema = Schema.Struct({ key: Schema.String, library: WorkflowLibrarySchema });
export type WorkflowSavedDto = typeof WorkflowSavedSchema.Type;

/** A workflow's position, as the change list and the sidebar badge show it. */
export const WorkflowPointerSchema = Schema.Struct({
  step: Schema.String,
  label: Schema.String,
  status: WorkflowStatus,
});
export type WorkflowPointerDto = typeof WorkflowPointerSchema.Type;

/** One workflow template or workflow step file as its page lists it: the file as written, and
 * what it parses to — or why it does not. The same shape as the action and profile files. */
export const WorkflowFileSchema = Schema.Struct({
  scope: WorkflowFileSource,
  workspace: Schema.optional(Schema.String),
  workspaceLabel: Schema.optional(Schema.String),
  repository: Schema.optional(Schema.String),
  id: Schema.String,
  path: Schema.String,
  text: Schema.String,
  label: Schema.optional(Schema.String),
  /** Present, and `false`, only for a file turned off (`enabled: false`). */
  enabled: Schema.optional(Schema.Literal(false)),
  problems: Schema.optional(Schema.Array(Schema.String)),
  /** A template that can be used but is worth a look, as its own scope's step files resolve it:
   * a step nothing reaches, an agent step with no instructions. Absent when there are none. */
  warnings: Schema.optional(Schema.Array(Schema.String)),
});
export type WorkflowFileDto = typeof WorkflowFileSchema.Type;

export const WorkflowFilesResponseSchema = Schema.Struct({
  workspaces: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  files: Schema.Array(WorkflowFileSchema),
});
export type WorkflowFilesResponseDto = typeof WorkflowFilesResponseSchema.Type;

export const WorkflowRepositoryFilesResponseSchema = Schema.Struct({
  repositories: Schema.Array(
    Schema.Struct({
      repository: Schema.String,
      files: Schema.Array(WorkflowFileSchema),
    }),
  ),
});
export type WorkflowRepositoryFilesResponseDto = typeof WorkflowRepositoryFilesResponseSchema.Type;

/** Where a page write lands: the global and workspace scopes beside the config file. A repository
 * file is written through the change-scoped routes instead; a built-in is never saved over. */
export const WorkflowFileWriteSchema = Schema.Struct({
  scope: Schema.Literals(["global", "workspace"]),
  workspace: Schema.optional(Schema.String),
  id: Schema.String,
  text: Schema.String,
});
export type WorkflowFileWriteDto = typeof WorkflowFileWriteSchema.Type;

export const WorkflowFileRefSchema = Schema.Struct({
  scope: Schema.Literals(["global", "workspace"]),
  workspace: Schema.optional(Schema.String),
  id: Schema.String,
});
export type WorkflowFileRefDto = typeof WorkflowFileRefSchema.Type;

export const WorkflowRepositoryFileWriteSchema = Schema.Struct({
  repository: Schema.String,
  id: Schema.String,
  text: Schema.String,
});
export type WorkflowRepositoryFileWriteDto = typeof WorkflowRepositoryFileWriteSchema.Type;

export const WorkflowRepositoryFileRefSchema = Schema.Struct({
  repository: Schema.String,
  id: Schema.String,
});
export type WorkflowRepositoryFileRefDto = typeof WorkflowRepositoryFileRefSchema.Type;

/** Which part of the workflow an agent reads. */
export const WorkflowGuidePart = Schema.Literals(["overview", "step"]);
export type WorkflowGuidePart = typeof WorkflowGuidePart.Type;

/** Every live change's workflow position, by change id: the sidebar's step badges. A change
 * without a workflow is absent. */
export const WorkflowPointersSchema = Schema.Record(Schema.String, WorkflowPointerSchema);
export type WorkflowPointersDto = typeof WorkflowPointersSchema.Type;
