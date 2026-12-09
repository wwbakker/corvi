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
import { freshStepId } from "@corvi/change-workflow/transitions";
import { edgesFrom } from "@corvi/change-workflow/validate";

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

/** Delete a step and its edges. The start moves to the first remaining step when it goes. */
export const removeStep = (definition: WorkflowDefinition, id: string): WorkflowDefinition => {
  const steps = definition.steps.filter((step) => step.id !== id);
  return {
    ...definition,
    start: definition.start === id ? (steps[0]?.id ?? "") : definition.start,
    steps,
    edges: definition.edges.filter((edge) => edge.from !== id && edge.to !== id),
  };
};

/** What connecting `from` to `to` needs before it can be made: an outcome for the new edge when
 * the step already has a way out, and one for that existing edge when it has none. */
export const connectionNeeds = (
  definition: WorkflowDefinition,
  from: string,
): { readonly outcome: boolean; readonly existing?: WorkflowEdge } => {
  const out = edgesFrom(definition, from);
  if (out.length === 0) return { outcome: false };
  const unnamed = out.find((edge) => edge.outcome === undefined);
  return unnamed === undefined ? { outcome: true } : { outcome: true, existing: unnamed };
};

/** Add an edge (`to` undefined ends the workflow); `existingOutcome` names the step's one unnamed
 * way out, which a second way out requires. */
export const connect = (
  definition: WorkflowDefinition,
  from: string,
  to: string | undefined,
  outcome?: string,
  existingOutcome?: string,
): WorkflowDefinition => {
  const name = outcome?.trim() ?? "";
  const existingName = existingOutcome?.trim() ?? "";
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
  return { ...definition, edges: [...edges, edge] };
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
