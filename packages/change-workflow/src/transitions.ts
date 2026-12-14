/** Moving a change's workflow and editing it: pure functions from a workflow (as the file is now)
 * and one operation to the next workflow, or the reason it cannot be done.
 *
 * Every operation is checked against the same validator the file is, so an edit that would leave
 * a workflow nobody can follow is refused here, whoever asked. Moves append to the history and
 * never rewrite it. */
import { Result } from "effect";

import type {
  WorkflowActor,
  WorkflowOperationDto,
  WorkflowRefusalReason,
} from "@corvi/contracts/change-workflow";
import {
  STEP_ID,
  isFileReference,
  type ChangeWorkflow,
  type WorkflowDefinition,
  type WorkflowEdge,
  type WorkflowHistoryEntry,
  type WorkflowStep,
  type WorkflowStepTemplate,
} from "./model.ts";
import { edgesFrom, onlyWay, outcomesOf, validateChangeWorkflow, waysOf } from "./validate.ts";

/** Why an operation was not applied: the reason a surface can act on, and the words for whoever
 * asked. */
export type WorkflowRefusal = {
  readonly reason: WorkflowRefusalReason;
  readonly message: string;
};

export type WorkflowOperation = WorkflowOperationDto;

/** What an operation needs besides the workflow: who asked, when, and — for `add` — the workflow
 * step it copies, already resolved by the caller (the files are the caller's to read). */
export type OperationContext = {
  readonly by: WorkflowActor;
  readonly at: string;
  readonly stepTemplate?: { readonly id: string; readonly step: WorkflowStepTemplate };
};

type Outcome = Result.Result<ChangeWorkflow, WorkflowRefusal>;

const refuse = (reason: WorkflowRefusalReason, message: string): Outcome => Result.fail({ reason, message });

/** Off is the user working without the workflow: nothing moves it forward until it is on again.
 * Edits and `jump` still apply, so it can be set up before it is turned back on. */
const OFF = "the workflow is off: turn it on first";

export const stepOf = (definition: WorkflowDefinition, id: string): WorkflowStep | undefined =>
  definition.steps.find((step) => step.id === id);

/** How many times a step was finished, from the history: the canvas shows "done 2×". */
export const visitsOf = (workflow: ChangeWorkflow, step: string): number =>
  workflow.history.filter((entry) => entry.event === "done" && entry.step === step).length;

/** The `done` that brought the workflow to its current step, with its note — still the arrival
 * after the user said continue at a halt there (`proceed` entries are skipped). */
export const arrivalOf = (workflow: ChangeWorkflow): WorkflowHistoryEntry | undefined => {
  for (let index = workflow.history.length - 1; index >= 0; index -= 1) {
    const entry = workflow.history[index];
    if (entry === undefined) return undefined;
    if (entry.event === "proceed" && entry.step === workflow.current) continue;
    return entry.event === "done" && entry.to === workflow.current ? entry : undefined;
  }
  return undefined;
};

/** A fresh workflow from a template: at its start, running — or waiting, when the start itself
 * halts. */
export const startWorkflow = (
  definition: WorkflowDefinition,
  context: { readonly template?: string; readonly by: WorkflowActor; readonly at: string },
): ChangeWorkflow => {
  const start = stepOf(definition, definition.start);
  return {
    ...definition,
    ...(context.template === undefined ? {} : { template: context.template }),
    current: definition.start,
    status: start?.halt === true ? "waiting" : "running",
    active: true,
    history: [{ event: "start", step: definition.start, by: context.by, at: context.at }],
  };
};

/** Keep a result only if it still validates: the one gate every edit passes. */
const checked = (workflow: ChangeWorkflow): Outcome => {
  const check = validateChangeWorkflow(workflow);
  return check.errors.length > 0 ? refuse("invalid", check.errors.join("; ")) : Result.succeed(workflow);
};

const finish = (
  workflow: ChangeWorkflow,
  operation: { outcome?: string; note?: string },
  context: OperationContext,
): Outcome => {
  const step = stepOf(workflow, workflow.current);
  if (step === undefined)
    return refuse("invalid", `the current step "${workflow.current}" is not in the workflow`);
  if (workflow.status === "finished") return refuse("finished", "the workflow is finished");
  if (!workflow.active) return refuse("off", OFF);
  if (workflow.status === "waiting") {
    return refuse("halted", `"${step.label}" is halted: wait for the user to say continue, then proceed`);
  }
  if (step.kind === "user" && context.by !== "user") {
    return refuse("user-step", `"${step.label}" is a user step: only the user can finish it`);
  }
  const note = operation.note?.trim() ?? "";
  const leaveBy = (edge: WorkflowEdge | undefined, outcome: string | undefined): Outcome => {
    const next = edge?.to === undefined ? undefined : stepOf(workflow, edge.to);
    if (edge?.to !== undefined && next === undefined)
      return refuse("invalid", `the edge from "${step.id}" goes to "${edge.to}", which is not a step`);
    const entry: WorkflowHistoryEntry = {
      event: "done",
      step: step.id,
      ...(next === undefined ? {} : { to: next.id }),
      ...(outcome === undefined ? {} : { outcome }),
      ...(note === "" ? {} : { note }),
      by: context.by,
      at: context.at,
    };
    return Result.succeed({
      ...workflow,
      ...(next === undefined ? {} : { current: next.id }),
      status: next === undefined ? "finished" : next.halt ? "waiting" : "running",
      history: [...workflow.history, entry],
    });
  };

  const ways = waysOf(workflow, step);
  const named = ways.flatMap((way) => way.outcome ?? []);
  const asked = operation.outcome ?? "";
  if (asked === "") {
    if (ways.length === 0) return leaveBy(undefined, undefined);
    if (ways.length > 1) {
      // Every outcome leads the same way: nothing depends on the answer.
      const only = onlyWay(edgesFrom(workflow, step.id));
      return only === undefined
        ? refuse("needs-outcome", `"${step.label}" needs an outcome: ${named.join(", ")}`)
        : leaveBy(only, undefined);
    }
  }
  const way = asked === "" ? ways[0] : ways.find((one) => one.outcome === asked);
  if (way === undefined) {
    // Another step's outcome is one given at the wrong step, not a note.
    const elsewhere = workflow.steps.some((one) => outcomesOf(workflow, one).includes(asked.trim()));
    return refuse(
      named.length === 0 && !elsewhere ? "no-outcomes" : "unknown-outcome",
      ways.length === 0
        ? `"${step.label}" is the last step: it has no outcome "${asked}"`
        : named.length > 0
          ? `"${step.label}" has no outcome "${asked}": ${named.join(", ")}`
          : `"${step.label}" has no named outcomes: finish it without one`,
    );
  }
  // Not an ending: a forgotten connection would finish the workflow unseen.
  if (way.edge === undefined) {
    return refuse(
      "invalid",
      `the outcome "${way.outcome}" of "${step.label}" is not connected: connect it to a step or to the end first`,
    );
  }
  return leaveBy(way.edge, way.outcome);
};

const proceed = (workflow: ChangeWorkflow, context: OperationContext): Outcome => {
  if (!workflow.active) return refuse("off", OFF);
  if (workflow.status !== "waiting")
    return refuse("not-halted", "nothing is halted: the workflow is not waiting");
  return Result.succeed({
    ...workflow,
    status: "running",
    history: [
      ...workflow.history,
      { event: "proceed", step: workflow.current, by: context.by, at: context.at },
    ],
  });
};

/** A jump is a hand on the pointer: it goes where it is told, and halts do not apply — whoever
 * jumped already decided. */
const jump = (workflow: ChangeWorkflow, target: string, context: OperationContext): Outcome => {
  const step = stepOf(workflow, target);
  if (step === undefined) return refuse("unknown-step", `no step "${target}"`);
  return Result.succeed({
    ...workflow,
    current: step.id,
    status: "running",
    history: [...workflow.history, { event: "jump", step: step.id, by: context.by, at: context.at }],
  });
};

const withStep = (
  workflow: ChangeWorkflow,
  id: string,
  change: (step: WorkflowStep) => WorkflowStep,
): Outcome => {
  if (stepOf(workflow, id) === undefined) return refuse("unknown-step", `no step "${id}"`);
  return checked({
    ...workflow,
    steps: workflow.steps.map((step) => (step.id === id ? change(step) : step)),
  });
};

/** A fresh id for a copied step: the name of the file it came from (`review` for
 * `workflow-steps/review`), numbered when it is taken (`review-2`). */
export const freshStepId = (definition: WorkflowDefinition, base: string): string => {
  const name =
    base
      .slice(base.lastIndexOf(":") + 1)
      .split("/")
      .at(-1) ?? "";
  const clean = STEP_ID.test(name) ? name : "step";
  if (stepOf(definition, clean) === undefined) return clean;
  for (let n = 2; ; n++) {
    const candidate = `${clean}-${n}`;
    if (stepOf(definition, candidate) === undefined) return candidate;
  }
};

/** The block a step spliced between two others is in: theirs, when both are in the same one. */
const blockBetween = (
  workflow: ChangeWorkflow,
  from: WorkflowStep,
  to: string | undefined,
): { readonly block?: string } =>
  from.block !== undefined && to !== undefined && stepOf(workflow, to)?.block === from.block
    ? { block: from.block }
    : {};

/** Copy a workflow step in. After a step with one way out it is spliced into that edge (`A → B`
 * becomes `A → new → B`, the outcome staying on the first half); after a step with no way out it
 * becomes that step's way out; with no `after` it stands alone until it is connected. */
const add = (workflow: ChangeWorkflow, after: string | undefined, context: OperationContext): Outcome => {
  const source = context.stepTemplate;
  if (source === undefined) return refuse("invalid", "no workflow step to copy");
  const id = freshStepId(workflow, source.id);
  const anchor = after === undefined ? undefined : stepOf(workflow, after);
  if (after !== undefined && anchor === undefined) return refuse("unknown-step", `no step "${after}"`);
  const lowest = workflow.steps.reduce((max, step) => Math.max(max, step.position.y), -140);
  const position =
    anchor === undefined ? { x: 0, y: lowest + 140 } : { x: anchor.position.x, y: anchor.position.y + 140 };
  // The copy remembers its step file, so saving the workflow as a template can point at it again.
  const { enabled: _enabled, ...content } = source.step;
  // A step file whose path Corvi cannot name (`Code review.step.md`) cannot be named in the file.
  const step: WorkflowStep = {
    id,
    ...(isFileReference(source.id) ? { step: source.id } : {}),
    ...content,
    position,
  };
  if (anchor === undefined) return checked({ ...workflow, steps: [...workflow.steps, step] });
  const out = edgesFrom(workflow, anchor.id);
  if (out.length > 1) {
    return refuse(
      "invalid",
      `"${anchor.label}" has several ways out: add the step without "after" and connect it`,
    );
  }
  const spliced = out[0];
  const edges =
    spliced === undefined
      ? [...workflow.edges, { from: anchor.id, to: id }]
      : [
          ...workflow.edges.filter((edge) => edge !== spliced),
          { ...spliced, to: id },
          spliced.to === undefined ? { from: id } : { from: id, to: spliced.to },
        ];
  // Steps below the new one move down a row, so the splice does not draw on top of them.
  const steps = workflow.steps.map((one) =>
    one.position.x === anchor.position.x && one.position.y > anchor.position.y
      ? { ...one, position: { x: one.position.x, y: one.position.y + 140 } }
      : one,
  );
  const placed = { ...step, ...blockBetween(workflow, anchor, spliced?.to) };
  return checked({ ...workflow, steps: [...steps, placed], edges });
};

/** The start of a workflow once step `id`, its start, is taken out: the first other step that one
 * leads to, or the first other step when it leads to none. */
export const startWithout = (definition: WorkflowDefinition, id: string): string | undefined =>
  edgesFrom(definition, id).find((edge) => edge.to !== undefined && edge.to !== id)?.to ??
  definition.steps.find((step) => step.id !== id)?.id;

/** Take a step out. Its ways in are reconnected to its one way out when it has exactly one, so
 * removing a step from a chain leaves the chain; the start moves on, and the current step stays. */
const remove = (workflow: ChangeWorkflow, id: string): Outcome => {
  const step = stepOf(workflow, id);
  if (step === undefined) return refuse("unknown-step", `no step "${id}"`);
  if (workflow.current === id)
    return refuse("invalid", `"${step.label}" is the current step: jump elsewhere first`);
  const out = edgesFrom(workflow, id);
  // The one way out the ways in are reconnected to: a step, or the end (`null`). A step that only
  // leads to itself has none.
  const bridge: string | null | undefined =
    out.length === 1 && out[0]!.to !== id ? (out[0]!.to ?? null) : undefined;
  const edges: WorkflowEdge[] = [];
  for (const edge of workflow.edges) {
    if (edge.from === id) continue;
    if (edge.to !== id) {
      edges.push(edge);
      continue;
    }
    if (bridge === undefined || bridge === edge.from) continue;
    if (bridge === null) {
      const { to: _removed, ...ending } = edge;
      edges.push(ending);
      continue;
    }
    // Its source may lead there already, by another outcome: both ways stay, told apart by name.
    edges.push({ ...edge, to: bridge });
  }
  const start = workflow.start === id ? (startWithout(workflow, id) ?? id) : workflow.start;
  return checked({ ...workflow, start, steps: workflow.steps.filter((one) => one.id !== id), edges });
};

/** Add an edge; without `to` it ends the workflow. An outcome new to a step that lists its outcomes is
 * added to them. */
const connect = (
  workflow: ChangeWorkflow,
  from: string,
  to: string | undefined,
  outcome: string | undefined,
): Outcome => {
  const source = stepOf(workflow, from);
  if (source === undefined) return refuse("unknown-step", `no step "${from}"`);
  if (to !== undefined && stepOf(workflow, to) === undefined)
    return refuse("unknown-step", `no step "${to}"`);
  const name = outcome?.trim() ?? "";
  const edge: WorkflowEdge = {
    from,
    ...(to === undefined ? {} : { to }),
    ...(name === "" ? {} : { outcome: name }),
  };
  const listed = source.outcomes;
  const steps =
    listed === undefined || name === "" || listed.includes(name)
      ? workflow.steps
      : workflow.steps.map((one) => (one === source ? { ...one, outcomes: [...listed, name] } : one));
  return checked({ ...workflow, steps, edges: [...workflow.edges, edge] });
};

/** Remove the edge from `from` to `to`, or the one with `outcome`; naming neither removes the
 * step's unnamed ending edge (what `connect <from>` alone made). It removes one edge: when several
 * outcomes lead to `to`, it asks which. */
const disconnect = (
  workflow: ChangeWorkflow,
  from: string,
  to: string | undefined,
  outcome: string | undefined,
): Outcome => {
  const matches = (edge: WorkflowEdge): boolean =>
    edge.from === from &&
    (to === undefined && outcome === undefined
      ? edge.to === undefined && edge.outcome === undefined
      : (to === undefined || edge.to === to) && (outcome === undefined || edge.outcome === outcome));
  const matching = workflow.edges.filter(matches);
  if (matching.length > 1) {
    const outcomes = matching.flatMap((edge) => edge.outcome ?? []).join(", ");
    return refuse("needs-outcome", `"${from}" leads to "${to}" by several outcomes, name one: ${outcomes}`);
  }
  const edges = workflow.edges.filter((edge) => !matches(edge));
  if (matching.length === 0) {
    return refuse(
      "invalid",
      `no edge from "${from}" ${
        to !== undefined
          ? `to "${to}"`
          : outcome !== undefined
            ? `with outcome "${outcome}"`
            : "that ends the workflow"
      }`,
    );
  }
  return checked({ ...workflow, edges });
};

/** Apply one operation. The caller reads the file, applies, and writes under the change's lock. */
export const applyWorkflowOperation = (
  workflow: ChangeWorkflow,
  operation: WorkflowOperation,
  context: OperationContext,
): Outcome => {
  switch (operation.op) {
    case "done":
      return finish(workflow, operation, context);
    case "proceed":
      return proceed(workflow, context);
    case "jump":
      return jump(workflow, operation.step, context);
    case "halt": {
      const edited = withStep(workflow, operation.step, (step) => ({ ...step, halt: operation.on }));
      // Turning off the halt the workflow is waiting at is the same as saying continue.
      if (Result.isFailure(edited) || operation.on || edited.success.current !== operation.step)
        return edited;
      return edited.success.status === "waiting" ? proceed(edited.success, context) : edited;
    }
    case "active":
      // Not in the history: that records the steps, not who followed them.
      return Result.succeed({ ...workflow, active: operation.on });
    case "add":
      return add(workflow, operation.after, context);
    case "remove":
      return remove(workflow, operation.step);
    case "connect":
      return connect(workflow, operation.from, operation.to, operation.outcome);
    case "disconnect":
      return disconnect(workflow, operation.from, operation.to, operation.outcome);
    case "instructions":
      return operation.step === undefined
        ? Result.succeed({ ...workflow, instructions: operation.text.trim() })
        : withStep(workflow, operation.step, (step) => ({ ...step, instructions: operation.text.trim() }));
  }
};

/** A workflow replaced whole (the page's editor, `import`) changes the graph only. What happened
 * stays as recorded — the previous history is kept whatever the new text says — and the pointer
 * status and on/off stay where they were: they move by operations, which check who may move them (a
 * user step, a halt). The one exception is a current step the new text renamed: when the old
 * id is gone, the pointer takes the new text's `current`, which has to be a step of it. */
export const replaceWorkflow = (previous: ChangeWorkflow | undefined, next: ChangeWorkflow): Outcome => {
  if (previous === undefined) return checked(next);
  const kept = stepOf(next, previous.current) !== undefined;
  // A rename names a step the old graph did not have; pointing at one it had is a move, and the
  // current step removed under it — which operations refuse.
  if (!kept && stepOf(previous, next.current) !== undefined) {
    return refuse(
      "invalid",
      `"${previous.current}" is the step the workflow is at: it cannot be removed (jump elsewhere first)`,
    );
  }
  return checked({
    ...next,
    history: previous.history,
    current: kept ? previous.current : next.current,
    status: previous.status,
    active: previous.active,
  });
};
