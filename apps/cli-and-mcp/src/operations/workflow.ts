/** This change's own workflow: reading it, moving through it, and editing it. Every call here is
 * the agent's (`by: agent`) — a user step is the user's to finish, on the page.
 *
 * The reusable files a workflow is copied from (workflow templates and workflow steps) are under
 * `setup` (`./setup.ts`), never here: this group only ever touches the change's own copy. */
import { Schema } from "effect";

import { ClientError } from "@corvi/client";
import {
  WorkflowRefusalSchema,
  type ChangeWorkflow,
  type ChangeWorkflowResponseDto,
} from "@corvi/contracts/change-workflow";
import { paneRoleOf } from "@corvi/contracts/pane-role";
import { questionsThroughCorvi } from "@corvi/contracts/questions";

import { CliFailure, EXIT } from "../errors.ts";
import { done, fileKey, inChange, profileFileOperations } from "./shared.ts";
import { operation, type Operation, type OperationContext, type Outcome } from "./types.ts";

const NoParameters = Schema.Struct({});

const StepParameter = Schema.NonEmptyString.annotate({
  description: "a step's id, as workflow show lists it",
});

const stepName = (workflow: ChangeWorkflow, id: string): string => {
  const label = workflow.steps.find((step) => step.id === id)?.label;
  return label === undefined || label === id ? `"${id}"` : `"${label}" (${id})`;
};

/** What `workflow done` did, in one line: the step it finished, through which outcome, and where
 * the workflow is now — so the answer says it worked before it shows the next step. */
const finished = (workflow: ChangeWorkflow | null): string => {
  const last = workflow?.history.at(-1);
  if (workflow === null || last === undefined || last.event !== "done") return "step finished";
  const via = last.outcome === undefined ? "" : ` via ${last.outcome}`;
  if (workflow.status === "finished")
    return `Finished ${stepName(workflow, last.step)}${via}: the workflow is finished.`;
  const now = workflow.status === "waiting" ? "halted before" : "now at";
  return `Finished ${stepName(workflow, last.step)}${via} → ${now} ${stepName(workflow, workflow.current)}.`;
};

const isRefusal = Schema.is(WorkflowRefusalSchema);

/** A `done` given an outcome and no note, refused because the step has no way out by that name:
 * the refusal also says where a note goes, as the caller's surface spells it — the outcome may be
 * a note in the wrong place (`workflow done "fixed it"`). The server names the reason in its
 * answer; any other error is left alone (undefined). */
const noteHint = (
  context: OperationContext,
  error: unknown,
  params: { readonly outcome?: string; readonly note?: string },
): CliFailure | undefined => {
  if (!(error instanceof ClientError) || !isRefusal(error.body)) return undefined;
  if (error.body.reason !== "unknown-outcome") return undefined;
  const outcome = params.outcome;
  if (outcome === undefined || outcome === "" || params.note !== undefined) return undefined;
  const note = context.surface.names(workflowDone)("note");
  return new CliFailure(
    `${error.message} — if "${outcome}" was meant as a note, pass it as ${note}`,
    EXIT.refused,
  );
};

/** The text of a `done` that can only be a note: given as the outcome, with no note, and refused
 * because the step has no named outcomes and no other step has one by that name. The refusal
 * changed nothing, so the step can be finished with the text as its note. */
const noteInOutcome = (
  error: unknown,
  params: { readonly outcome?: string; readonly note?: string },
): string | undefined => {
  if (!(error instanceof ClientError) || !isRefusal(error.body)) return undefined;
  if (error.body.reason !== "no-outcomes" || params.note !== undefined) return undefined;
  return params.outcome === undefined || params.outcome.trim() === "" ? undefined : params.outcome;
};

/** After a move, what the agent needs next is the step it is at now: print it at once rather than
 * make it ask. */
const stepAfter = async (context: OperationContext, said: string, value: unknown): Promise<Outcome> => {
  const guide = await context.client.workflow.guide(inChange(context), "step");
  return done(value, `${said}\n\n${guide.text}`);
};

/** What a pane is told when its change's workflow sends questions through Corvi but the pane was
 * opened before it did: where a pane's questions go is fixed when it opens, so this one has no
 * `inbox` tool and no notice of an answer, and nothing else would tell its agent. Undefined for a
 * pane that carries the setting, a pane of another change or of a subagent (whose questions are
 * its replies), and outside a pane. The command line is named whatever the surface: the tool is
 * what this pane lacks. */
const unreachedPaneNotice = (
  context: Pick<OperationContext, "env" | "role">,
  workflow: ChangeWorkflow | null,
): string | undefined => {
  if (workflow?.questions !== "corvi" || questionsThroughCorvi(context.env)) return undefined;
  const pane = paneRoleOf(context.env);
  if (pane?.role !== "change" || context.role.role !== "change") return undefined;
  if (pane.changeId.trim() !== context.role.changeId || context.env.CORVI_SUBAGENT_ID) return undefined;
  return [
    "This workflow sends questions through Corvi, but this pane was opened before it did: it has no",
    "inbox tool and is not told when the user answers. Do not put a question to the user in your",
    "reply: nobody is watching this terminal. Run `corvi inbox ask` as a shell command instead, and",
    "run `corvi inbox read` yourself after each step. A window the user restarts gets the tool",
    "(Corvi's Questions page names the ones to restart).",
  ].join("\n");
};

/** The overview, with the notice for a pane the workflow's questions setting did not reach. */
const overview = async (context: OperationContext): Promise<Outcome> => {
  const guide = await context.client.workflow.guide(inChange(context), "overview");
  const notice = unreachedPaneNotice(context, guide.workflow);
  return done(guide.workflow, notice === undefined ? guide.text : `${guide.text}\n\n${notice}`);
};

/** An edit's answer: what changed, and the warnings the workflow now has. */
const edited = (
  said: string,
  answer: { readonly workflow: unknown; readonly warnings?: readonly string[] },
): Outcome =>
  done(
    answer.workflow,
    answer.warnings === undefined || answer.warnings.length === 0
      ? said
      : `${said}\nwarnings:\n  ${answer.warnings.join("\n  ")}`,
  );

export const workflowShow = operation({
  name: "workflow.show",
  cliPath: ["workflow", "show"],
  audience: { agent: "workflow" },
  summary: "the whole workflow, read once: its instructions, every step and its ways out, where it stands",
  scope: "change",
  parameters: NoParameters,
  run: overview,
});

export const workflowStep = operation({
  name: "workflow.step",
  cliPath: ["workflow", "step"],
  audience: { agent: "workflow" },
  summary: "the current step: its instructions, its ways out, and the note that led here",
  scope: "change",
  parameters: NoParameters,
  run: async (context) => {
    const guide = await context.client.workflow.guide(inChange(context), "step");
    return done(guide.workflow, guide.text);
  },
});

export const workflowDone = operation({
  name: "workflow.done",
  cliPath: ["workflow", "done"],
  audience: { agent: "workflow" },
  summary: "finish the current step, through one of its outcomes when it has several",
  scope: "change",
  parameters: Schema.Struct({
    outcome: Schema.optionalKey(Schema.String).annotate({
      description: "the outcome to leave through, when the step has several (approved, changes-requested, …)",
    }),
    note: Schema.optionalKey(Schema.String).annotate({
      description: "a note for the next step: what was done, or what to fix",
    }),
  }),
  cli: { positionals: ["outcome"] },
  run: async (context, params) => {
    const finish = (given: {
      readonly outcome?: string;
      readonly note?: string;
    }): Promise<ChangeWorkflowResponseDto> =>
      context.client.workflow.operate(inChange(context), { op: "done", ...given }, "agent");
    let takenAsNote = false;
    const answer = await finish({
      ...(params.outcome === undefined ? {} : { outcome: params.outcome }),
      ...(params.note === undefined ? {} : { note: params.note }),
    }).catch((error: unknown) => {
      const note = noteInOutcome(error, params);
      if (note === undefined) throw noteHint(context, error, params) ?? error;
      takenAsNote = true;
      return finish({ note });
    });
    const said = finished(answer.workflow);
    return stepAfter(
      context,
      takenAsNote ? `${said} The step has no named outcomes: your text was taken as the note.` : said,
      answer.workflow,
    );
  },
});

export const workflowProceed = operation({
  name: "workflow.proceed",
  cliPath: ["workflow", "proceed"],
  audience: { agent: "workflow" },
  summary: "release a halt, once the user said continue",
  scope: "change",
  parameters: NoParameters,
  run: async (context) => {
    const answer = await context.client.workflow.operate(inChange(context), { op: "proceed" }, "agent");
    return stepAfter(context, "halt released", answer.workflow);
  },
});

export const workflowJump = operation({
  name: "workflow.jump",
  cliPath: ["workflow", "jump"],
  audience: { agent: "workflow" },
  summary: "move the current step by hand (halts do not apply)",
  scope: "change",
  parameters: Schema.Struct({ step: StepParameter }),
  cli: { positionals: ["step"] },
  run: async (context, params) => {
    const answer = await context.client.workflow.operate(
      inChange(context),
      { op: "jump", step: params.step },
      "agent",
    );
    return stepAfter(context, `jumped to ${params.step}`, answer.workflow);
  },
});

export const workflowHalt = operation({
  name: "workflow.halt",
  cliPath: ["workflow", "halt"],
  audience: { agent: "workflow" },
  summary: "turn a step's halt (stop before entering it) on or off",
  scope: "change",
  parameters: Schema.Struct({
    step: StepParameter,
    halt: Schema.Literals(["on", "off"]).annotate({ description: "on or off" }),
  }),
  cli: { positionals: ["step", "halt"] },
  run: async (context, params) => {
    const answer = await context.client.workflow.operate(
      inChange(context),
      { op: "halt", step: params.step, on: params.halt === "on" },
      "agent",
    );
    return edited(`halt ${params.halt} for ${params.step}`, answer);
  },
});

export const workflowAdd = operation({
  name: "workflow.add",
  cliPath: ["workflow", "add"],
  audience: { agent: "workflow" },
  summary: "copy a workflow step into this workflow, optionally right after a step",
  scope: "change",
  parameters: Schema.Struct({
    template: Schema.NonEmptyString.annotate({
      description: "the workflow step to copy, by id or key (workflow library lists them)",
    }),
    after: Schema.optionalKey(Schema.String).annotate({
      description: "the step it goes after: spliced into that step's one way out",
    }),
  }),
  cli: { positionals: ["template"] },
  run: async (context, params) => {
    const answer = await context.client.workflow.operate(
      inChange(context),
      {
        op: "add",
        template: params.template,
        ...(params.after === undefined ? {} : { after: params.after }),
      },
      "agent",
    );
    return edited(
      `added ${params.template}${params.after === undefined ? "" : ` after ${params.after}`}`,
      answer,
    );
  },
});

export const workflowRemove = operation({
  name: "workflow.remove",
  cliPath: ["workflow", "remove"],
  audience: { agent: "workflow" },
  summary: "take a step out (its ways in reconnect to its one way out; the start moves to the step after it)",
  scope: "change",
  parameters: Schema.Struct({ step: StepParameter }),
  cli: { positionals: ["step"] },
  run: async (context, params) => {
    const answer = await context.client.workflow.operate(
      inChange(context),
      { op: "remove", step: params.step },
      "agent",
    );
    return edited(`removed ${params.step}`, answer);
  },
});

const EdgeTarget = {
  from: Schema.NonEmptyString.annotate({ description: "the step the edge leaves" }),
  to: Schema.optionalKey(Schema.String).annotate({
    description: "the step the edge goes to; without it the edge ends the workflow",
  }),
  outcome: Schema.optionalKey(Schema.String).annotate({
    description:
      "which of the step's outcomes the edge takes (needed when it has several ways out; several may lead to the same step, or to the end). connect adds a name the step does not list yet",
  }),
};

export const workflowConnect = operation({
  name: "workflow.connect",
  cliPath: ["workflow", "connect"],
  audience: { agent: "workflow" },
  summary: "add an edge between two steps (or from a step to the end)",
  scope: "change",
  parameters: Schema.Struct(EdgeTarget),
  cli: { positionals: ["from", "to"] },
  run: async (context, params) => {
    const answer = await context.client.workflow.operate(
      inChange(context),
      {
        op: "connect",
        from: params.from,
        ...(params.to === undefined || params.to === "" ? {} : { to: params.to }),
        ...(params.outcome === undefined ? {} : { outcome: params.outcome }),
      },
      "agent",
    );
    return edited(`connected ${params.from} → ${params.to ?? "end"}`, answer);
  },
});

export const workflowDisconnect = operation({
  name: "workflow.disconnect",
  cliPath: ["workflow", "disconnect"],
  audience: { agent: "workflow" },
  summary:
    "remove an edge, named by its target or its outcome; naming neither removes the unnamed edge that ends the workflow",
  scope: "change",
  parameters: Schema.Struct(EdgeTarget),
  cli: { positionals: ["from", "to"] },
  run: async (context, params) => {
    const to = params.to === "" ? undefined : params.to;
    const outcome = params.outcome === "" ? undefined : params.outcome;
    const answer = await context.client.workflow.operate(
      inChange(context),
      {
        op: "disconnect",
        from: params.from,
        ...(to === undefined ? {} : { to }),
        ...(outcome === undefined ? {} : { outcome }),
      },
      "agent",
    );
    return edited(`disconnected ${params.from} → ${params.to || params.outcome || "end"}`, answer);
  },
});

export const workflowInstructions = operation({
  name: "workflow.instructions",
  cliPath: ["workflow", "instructions"],
  audience: { agent: "workflow" },
  summary: "replace the workflow's own instructions, or one step's",
  scope: "change",
  parameters: Schema.Struct({
    step: Schema.optionalKey(Schema.String).annotate({
      description: "the step whose instructions to replace; without it, the workflow's own",
    }),
    text: Schema.String.annotate({ description: "the new instructions" }),
  }),
  cli: { text: "text" },
  run: async (context, params) => {
    const answer = await context.client.workflow.operate(
      inChange(context),
      { op: "instructions", text: params.text, ...(params.step === undefined ? {} : { step: params.step }) },
      "agent",
    );
    return edited(
      params.step === undefined
        ? "workflow instructions replaced"
        : `instructions of ${params.step} replaced`,
      answer,
    );
  },
});

export const workflowExport = operation({
  name: "workflow.export",
  cliPath: ["workflow", "export"],
  audience: { agent: "workflow" },
  summary: "the workflow's file, as YAML",
  scope: "change",
  parameters: NoParameters,
  run: async (context) => {
    const answer = await context.client.workflow.read(inChange(context));
    if (answer.text.trim() === "") throw new CliFailure("this change has no workflow", EXIT.failure);
    return done({ text: answer.text, revision: answer.revision }, answer.text.trimEnd());
  },
});

export const workflowImport = operation({
  name: "workflow.import",
  cliPath: ["workflow", "import"],
  audience: { agent: "workflow" },
  summary: "replace the workflow's file whole (the history is kept)",
  scope: "change",
  parameters: Schema.Struct({
    content: Schema.String.annotate({ description: "the whole workflow file, as YAML" }),
    revision: Schema.optionalKey(Schema.String).annotate({
      description: "the revision export answered: refused when the file moved since",
    }),
  }),
  cli: { text: "content" },
  check: (params) => (params.content.trim() === "" ? "workflow import needs the file's text" : undefined),
  run: async (context, params) => {
    const answer = await context.client.workflow.write(inChange(context), params.content, params.revision);
    return edited("workflow replaced", answer);
  },
});

export const workflowLibrary = operation({
  name: "workflow.library",
  cliPath: ["workflow", "library"],
  audience: { agent: "workflow" },
  summary: "the workflow templates this change can attach and the workflow steps it can add",
  scope: "change",
  parameters: NoParameters,
  run: async (context) => {
    const library = await context.client.workflow.library(inChange(context));
    return done(
      library,
      [
        "templates:",
        ...library.templates.map((one) => `  ${one.key}\t${one.label}`),
        "steps:",
        ...library.steps.map((one) => `  ${one.key}\t${one.label} (${one.kind}${one.halt ? ", halts" : ""})`),
      ].join("\n"),
    );
  },
});

export const workflowAttach = operation({
  name: "workflow.attach",
  cliPath: ["workflow", "attach"],
  audience: { agent: "workflow" },
  summary: "give this change a workflow, copied from a workflow template",
  scope: "change",
  parameters: Schema.Struct({
    template: Schema.NonEmptyString.annotate({ description: "the workflow template, by id or key" }),
  }),
  cli: { positionals: ["template"] },
  run: async (context, params) => {
    await context.client.workflow.attach(inChange(context), params.template, "agent");
    return overview(context);
  },
});

export const workflowDetach = operation({
  name: "workflow.detach",
  cliPath: ["workflow", "detach"],
  audience: { agent: "workflow" },
  summary: "take the workflow off this change; its history goes with it",
  scope: "change",
  parameters: Schema.Struct({
    force: Schema.optionalKey(Schema.Boolean).annotate({ description: "confirm that the history goes too" }),
  }),
  run: async (context, params) => {
    if (params.force !== true) {
      throw new CliFailure(
        `detaching discards the workflow and its history — rerun with ${context.surface.enabled("force")}`,
        EXIT.refused,
      );
    }
    await context.client.workflow.detach(inChange(context));
    return done({ detached: true }, "workflow detached");
  },
});

/** On and off: the user working on the change by hand turns it off, and the workflow waits,
 * unfollowed, where it is. */
const workflowActive = (on: boolean): Operation<typeof NoParameters.Type> =>
  operation({
    name: on ? "workflow.on" : "workflow.off",
    cliPath: ["workflow", on ? "on" : "off"],
    audience: { agent: "workflow" },
    summary: on
      ? "turn the workflow back on, where it was: follow it again"
      : "turn the workflow off while the user works by hand; it keeps where it is and its history",
    scope: "change",
    parameters: NoParameters,
    run: async (context) => {
      const answer = await context.client.workflow.operate(inChange(context), { op: "active", on }, "agent");
      return on ? stepAfter(context, "workflow on", answer.workflow) : done(answer.workflow, "workflow off");
    },
  });

export const workflowOn = workflowActive(true);
export const workflowOff = workflowActive(false);

export const workflowSaveAs = operation({
  name: "workflow.saveAs",
  cliPath: ["workflow", "save-as"],
  audience: { agent: "workflow" },
  summary: "save this workflow's graph as a workflow template, or one of its steps as a workflow step",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({
      description: "the new file's id (its name without .yaml for a template, .md for a step)",
    }),
    step: Schema.optionalKey(Schema.String).annotate({
      description: "save this step as a workflow step, instead of the whole workflow as a template",
    }),
    scope: Schema.Literals(["global", "workspace", "repository"]).annotate({
      description: "where to save it: global, workspace (the change's own unless named) or repository",
    }),
    workspace: Schema.optionalKey(Schema.String).annotate({
      description: "the workspace's id, with scope workspace",
    }),
    repository: Schema.optionalKey(Schema.String).annotate({
      description: "the change repository's name, with scope repository",
    }),
    overwrite: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "with step: replace an existing workflow step file of that id — every template that points to it changes",
    }),
  }),
  cli: { positionals: ["id"] },
  check: (params, name) =>
    params.scope === "repository" && (params.repository === undefined || params.repository === "")
      ? `${name("scope")} repository needs ${name("repository")} <name>`
      : undefined,
  run: async (context, params) => {
    const saved = await context.client.workflow.saveAs(inChange(context), params);
    return done({ key: saved.key, id: params.id, scope: params.scope }, `saved ${saved.key}`);
  },
});

export const WORKFLOW_OPERATIONS = [
  workflowShow,
  workflowStep,
  workflowDone,
  workflowProceed,
  workflowJump,
  workflowHalt,
  workflowAdd,
  workflowRemove,
  workflowConnect,
  workflowDisconnect,
  workflowInstructions,
  workflowExport,
  workflowImport,
  workflowLibrary,
  workflowAttach,
  workflowDetach,
  workflowOn,
  workflowOff,
  workflowSaveAs,
] as const;

// --- The reusable files, under `setup` -------------------------------------------------------------

const workflowFileList = (
  kind: "workflow-templates" | "workflow-steps",
  noun: string,
): Operation<typeof NoParameters.Type> =>
  operation({
    name: `${kind}.list`,
    cliPath: ["setup", kind, "list"],
    audience: { agent: "setup" },
    summary: `the ${noun} files, as written (with their problems)`,
    scope: "change",
    parameters: NoParameters,
    run: async ({ client }) => {
      const listed = await (
        kind === "workflow-templates" ? client.workflow.templates : client.workflow.steps
      ).files();
      // The shipped files are copied to global, where they are listed as the user's own.
      const files = listed.files.filter((file) => file.scope !== "builtin");
      return done(
        { ...listed, files },
        files
          .map(
            (file) =>
              `${fileKey(file)}\t${file.label ?? ""}${file.enabled === false ? "\t(off)" : ""}${file.problems === undefined ? "" : `\t${file.problems.join("; ")}`}${file.warnings === undefined ? "" : `\twarnings: ${file.warnings.join("; ")}`}`,
          )
          .join("\n"),
      );
    },
  });

export const workflowTemplatesList = workflowFileList("workflow-templates", "workflow template");
export const [workflowTemplatesWrite, workflowTemplatesDelete] = profileFileOperations({
  family: "workflow-templates",
  noun: "workflow template",
  tool: "setup",
  prefix: "workflow-templates",
  path: ["setup", "workflow-templates"],
  contentDescription:
    "the whole workflow template, as YAML: label, start, steps, edges; a step is { id, step: <workflow step id>, position } (a reference to that step file), { id, workflow: <workflow template id>, position } (that whole workflow as one block, whose outcomes are the ones it ends with) or written out in full (id, label, kind, halt, phase, outcomes, instructions, position); an edge is { from, to, outcome }: without to it ends the workflow, and one edge without outcome takes every outcome of its step",
  extension: ".yaml",
  api: ({ client }) => client.workflow.templates,
});
export const workflowStepsList = workflowFileList("workflow-steps", "workflow step");
export const [workflowStepsWrite, workflowStepsDelete] = profileFileOperations({
  family: "workflow-steps",
  noun: "workflow step",
  tool: "setup",
  prefix: "workflow-steps",
  path: ["setup", "workflow-steps"],
  api: ({ client }) => client.workflow.steps,
});

export const WORKFLOW_FILE_OPERATIONS = [
  workflowTemplatesList,
  workflowTemplatesWrite,
  workflowTemplatesDelete,
  workflowStepsList,
  workflowStepsWrite,
  workflowStepsDelete,
] as const;
