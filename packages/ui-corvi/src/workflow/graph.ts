/** The editor's edits, as pure functions over a workflow definition: what a drop, a connect, a
 * rename or a delete on the canvas makes of the graph. The page keeps none of its own structure —
 * every edit is a new definition, checked by the same validator the server uses before it is
 * saved. */
import type {
  WorkflowBlock,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowStep,
} from "@corvi/contracts/change-workflow";
import { endingsOf } from "@corvi/change-workflow/blocks";
import { freshStepId } from "@corvi/change-workflow/transitions";
import { edgesFrom, onlyWay, outcomesOf } from "@corvi/change-workflow/validate";

/** The two nodes that are not steps: where the workflow begins, and where ending edges go. The
 * connection from the start node is the definition's `start`, not one of its edges. */
export const START_NODE = "__start__";
export const END_NODE = "__end__";

/** Steps whose columns are closer than this are above each other: about a step's width. */
const COLUMN = 200;

/** The steps above the start in its own column: the start node sits above them too, and its line goes
 * around them. */
export const stepsAboveStart = (definition: WorkflowDefinition): readonly WorkflowStep[] => {
  const start = definition.steps.find((step) => step.id === definition.start);
  return start === undefined
    ? []
    : definition.steps.filter(
        ({ position }) => position.y < start.position.y && Math.abs(position.x - start.position.x) < COLUMN,
      );
};

/** Where the start node sits: above the start, and above what is over it in its column. */
export const startPosition = (definition: WorkflowDefinition): { x: number; y: number } => {
  const start = definition.steps.find((step) => step.id === definition.start) ?? definition.steps[0];
  const highest = stepsAboveStart(definition).reduce(
    (min, step) => Math.min(min, step.position.y),
    start?.position.y ?? 0,
  );
  return { x: (start?.position.x ?? 0) + 30, y: highest - 130 };
};

/** Where the end node sits: under the lowest step, in the start's column. */
export const endPosition = (definition: WorkflowDefinition): { x: number; y: number } => {
  const start = definition.steps.find((step) => step.id === definition.start) ?? definition.steps[0];
  const lowest = definition.steps.reduce((max, step) => Math.max(max, step.position.y), 0);
  return { x: (start?.position.x ?? 0) + 30, y: lowest + 160 };
};

export const edgeKey = (edge: WorkflowEdge): string =>
  `${edge.from}→${edge.to ?? END_NODE}:${edge.outcome ?? ""}`;

export const withStep = (
  definition: WorkflowDefinition,
  id: string,
  change: (step: WorkflowStep) => WorkflowStep,
): WorkflowDefinition => ({
  ...definition,
  steps: definition.steps.map((step) => (step.id === id ? change(step) : step)),
});

/** A copy of a workflow step dropped at a position; the first step of an empty graph is its start.
 * `step` is the workflow step file it is: a reference in a template, where it came from in a
 * change's workflow. `workflow` makes it a block of a template, and `block` puts it in one whose
 * steps are written out. */
export const addStep = (
  definition: WorkflowDefinition,
  template: {
    readonly id: string;
    readonly step?: string;
    readonly workflow?: string;
    readonly block?: string;
    readonly label: string;
    readonly kind: WorkflowStep["kind"];
    readonly halt: boolean;
    readonly phase?: WorkflowStep["phase"];
    readonly outcomes?: WorkflowStep["outcomes"];
    readonly instructions: string;
  },
  position: { x: number; y: number },
): { readonly definition: WorkflowDefinition; readonly id: string } => {
  const id = freshStepId(definition, template.id);
  const step: WorkflowStep = {
    id,
    ...(template.step === undefined ? {} : { step: template.step }),
    ...(template.workflow === undefined ? {} : { workflow: template.workflow }),
    ...(template.block === undefined ? {} : { block: template.block }),
    label: template.label,
    kind: template.kind,
    halt: template.halt,
    ...(template.phase === undefined ? {} : { phase: template.phase }),
    ...(template.outcomes === undefined ? {} : { outcomes: template.outcomes }),
    instructions: template.instructions,
    position: { x: Math.round(position.x), y: Math.round(position.y) },
  };
  return {
    id,
    definition: {
      ...definition,
      start: definition.steps.length === 0 ? id : definition.start,
      steps: [...definition.steps, step],
    },
  };
};

export const duplicateStep = (definition: WorkflowDefinition, id: string): WorkflowDefinition => {
  const step = definition.steps.find((one) => one.id === id);
  if (step === undefined) return definition;
  return addStep(definition, step, { x: step.position.x + 40, y: step.position.y + 40 }).definition;
};

/** Change what a block says of its steps: its name, its instructions. */
export const withBlock = (
  definition: WorkflowDefinition,
  id: string,
  change: (block: WorkflowBlock) => WorkflowBlock,
): WorkflowDefinition => ({
  ...definition,
  blocks: (definition.blocks ?? []).map((block) => (block.id === id ? change(block) : block)),
});

/** Delete steps and their edges. A deleted start stays named, for the validator to report: a template's
 * draft waits for another one, and a change's workflow moves it (`withDefinition`). */
export const removeSteps = (definition: WorkflowDefinition, ids: readonly string[]): WorkflowDefinition => ({
  ...definition,
  steps: definition.steps.filter((step) => !ids.includes(step.id)),
  edges: definition.edges.filter(
    (edge) => !ids.includes(edge.from) && (edge.to === undefined || !ids.includes(edge.to)),
  ),
});

/** The outcomes a step's ways out choose from: the ones it lists or, for a block, the ones its workflow
 * (`inner`) ends with — none when that can end without a name, which only an unnamed way out takes.
 * Undefined for a step that lists none: its ways out are named as they are made. */
export const outcomeChoices = (
  step: WorkflowStep,
  inner: WorkflowDefinition | undefined,
): readonly string[] | undefined => {
  if (inner === undefined) return step.outcomes;
  const endings = endingsOf(inner);
  return endings.some((ending) => ending.outcome === undefined)
    ? []
    : [...new Set(endings.flatMap((ending) => ending.outcome ?? []))];
};

/** The outcomes of a step that no way out takes. A block without any way out ends the workflow with its
 * own endings, so it has none. */
export const unconnectedOutcomes = (
  definition: WorkflowDefinition,
  step: WorkflowStep,
  inner: WorkflowDefinition | undefined,
): readonly string[] => {
  const out = edgesFrom(definition, step.id);
  if (onlyWay(out) !== undefined || (step.workflow !== undefined && out.length === 0)) return [];
  return (outcomeChoices(step, inner) ?? []).filter(
    (outcome) => !out.some((edge) => edge.outcome === outcome),
  );
};

/** What a new way out of a step needs before it can be made. `connect`: nothing, and the outcome it
 * takes when only one is left. `full`: every outcome already has its way out. `ask`: which outcome it
 * is, from `outcomes` or typed without them; `any` when it may also take every outcome, `existing`
 * when the unnamed way out the step already has needs an outcome too. */
export type ConnectionPlan =
  | { readonly kind: "connect"; readonly outcome?: string }
  | { readonly kind: "full" }
  | {
      readonly kind: "ask";
      readonly outcomes?: readonly string[];
      readonly any: boolean;
      readonly existing: boolean;
    };

export const planConnection = (
  definition: WorkflowDefinition,
  step: WorkflowStep,
  inner: WorkflowDefinition | undefined,
): ConnectionPlan => {
  const out = edgesFrom(definition, step.id);
  const existing = onlyWay(out) !== undefined;
  const choices = outcomeChoices(step, inner);
  if (choices === undefined)
    return out.length === 0 ? { kind: "connect" } : { kind: "ask", any: false, existing };
  const free = choices.filter((outcome) => !out.some((edge) => edge.outcome === outcome));
  if (out.length === 0 && free.length === 0) return { kind: "connect" };
  if (free.length < (existing ? 2 : 1)) return { kind: "full" };
  return free.length === 1
    ? { kind: "connect", outcome: free[0]! }
    : { kind: "ask", outcomes: free, any: out.length === 0, existing };
};

/** Add an edge (`to` undefined ends the workflow); `existingOutcome` names the step's one unnamed
 * way out, which a second way out requires. `list` makes the step list the outcomes its ways out
 * have, so one stays when its way out is deleted. */
export const connect = (
  definition: WorkflowDefinition,
  from: string,
  to: string | undefined,
  names: { readonly outcome?: string; readonly existing?: string; readonly list?: boolean } = {},
): WorkflowDefinition => {
  const name = names.outcome?.trim() ?? "";
  const existingName = names.existing?.trim() ?? "";
  const edges = definition.edges.map((edge) =>
    edge.from === from && edge.outcome === undefined && existingName !== ""
      ? { ...edge, outcome: existingName }
      : edge,
  );
  const edge: WorkflowEdge = {
    from,
    ...(to === undefined ? {} : { to }),
    ...(name === "" ? {} : { outcome: name }),
  };
  const next = { ...definition, edges: [...edges, edge] };
  if (names.list !== true || name === "") return next;
  return withStep(next, from, (step) =>
    step.outcomes === undefined ? { ...step, outcomes: outcomesOf(next, step) } : step,
  );
};

/** Give a step one more outcome. */
export const addOutcome = (definition: WorkflowDefinition, id: string, outcome: string): WorkflowDefinition =>
  withStep(definition, id, (step) => ({ ...step, outcomes: [...outcomesOf(definition, step), outcome] }));

/** Rename one of a step's outcomes: its way out follows. */
export const renameStepOutcome = (
  definition: WorkflowDefinition,
  id: string,
  from: string,
  to: string,
): WorkflowDefinition => {
  const renamed = withStep(definition, id, (step) => ({
    ...step,
    outcomes: outcomesOf(definition, step).map((one) => (one === from ? to : one)),
  }));
  return {
    ...renamed,
    edges: renamed.edges.map((edge) =>
      edge.from === id && edge.outcome === from ? { ...edge, outcome: to } : edge,
    ),
  };
};

/** Take an outcome from a step, with its way out. */
export const removeOutcome = (
  definition: WorkflowDefinition,
  id: string,
  outcome: string,
): WorkflowDefinition => {
  const removed = withStep(definition, id, (step) => {
    const left = outcomesOf(definition, step).filter((one) => one !== outcome);
    const { outcomes: _outcomes, ...rest } = step;
    return left.length === 0 ? rest : { ...rest, outcomes: left };
  });
  return {
    ...removed,
    edges: removed.edges.filter((edge) => edge.from !== id || edge.outcome !== outcome),
  };
};

export const removeEdge = (definition: WorkflowDefinition, key: string): WorkflowDefinition => ({
  ...definition,
  edges: definition.edges.filter((edge) => edgeKey(edge) !== key),
});

export const renameOutcome = (
  definition: WorkflowDefinition,
  key: string,
  outcome: string,
): WorkflowDefinition => {
  const name = outcome.trim();
  return {
    ...definition,
    edges: definition.edges.map((edge) => {
      if (edgeKey(edge) !== key) return edge;
      const { outcome: _old, ...rest } = edge;
      return name === "" ? rest : { ...rest, outcome: name };
    }),
  };
};

/** A step renamed by id: its edges, the start and (for a change's workflow) the pointer follow. */
export const renameStepId = <D extends WorkflowDefinition & { current?: string }>(
  definition: D,
  from: string,
  to: string,
): D => ({
  ...definition,
  start: definition.start === from ? to : definition.start,
  ...(definition.current === undefined
    ? {}
    : { current: definition.current === from ? to : definition.current }),
  steps: definition.steps.map((step) => (step.id === from ? { ...step, id: to } : step)),
  edges: definition.edges.map((edge) => ({
    ...edge,
    from: edge.from === from ? to : edge.from,
    ...(edge.to === undefined ? {} : { to: edge.to === from ? to : edge.to }),
  })),
});
