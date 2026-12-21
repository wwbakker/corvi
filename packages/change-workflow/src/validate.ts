/** The one structural check every surface goes through — the page, the CLI, MCP, and a file
 * edited by hand — so a workflow that cannot be followed is never saved.
 *
 * Errors make a workflow unusable: no start, an edge to nowhere, two ways out of a step that
 * cannot be told apart. Warnings are worth a look but harmless: a step nothing reaches, an outcome
 * that leads nowhere yet, an agent step with no instructions for its agent to follow. */
import type { ChangeWorkflow, WorkflowDefinition, WorkflowEdge, WorkflowStep } from "./model.ts";

export type WorkflowCheck = {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
};

/** The edges out of one step, in file order. */
export const edgesFrom = (definition: WorkflowDefinition, step: string): readonly WorkflowEdge[] =>
  definition.edges.filter((edge) => edge.from === step);

/** The one unnamed edge among a step's ways out, which every outcome takes, when it has that. */
export const onlyWay = (ways: readonly WorkflowEdge[]): WorkflowEdge | undefined =>
  ways.length === 1 && ways[0]?.outcome === undefined ? ways[0] : undefined;

/** One way a step can finish: its outcome, when it has a name, and the edge that takes it. Without an
 * edge the outcome leads nowhere yet, and the step cannot be finished with it. */
export type StepWay = { readonly outcome?: string; readonly edge?: WorkflowEdge };

/** The ways a step can finish: the outcomes it lists, or what its edges name when it lists none. A
 * step with no way at all ends the workflow. */
export const waysOf = (definition: WorkflowDefinition, step: WorkflowStep): readonly StepWay[] => {
  const edges = edgesFrom(definition, step.id);
  if (step.outcomes === undefined)
    return edges.map((edge) => ({ ...(edge.outcome === undefined ? {} : { outcome: edge.outcome }), edge }));
  const only = onlyWay(edges);
  return step.outcomes.map((outcome) => {
    const edge = only ?? edges.find((one) => one.outcome === outcome);
    return { outcome, ...(edge === undefined ? {} : { edge }) };
  });
};

/** The names a step's ways out can have now: listed, or given to its edges. */
export const outcomesOf = (definition: WorkflowDefinition, step: WorkflowStep): readonly string[] =>
  waysOf(definition, step).flatMap((way) => way.outcome ?? []);

/** Every step the start reaches by following edges. */
export const reachableSteps = (definition: WorkflowDefinition): ReadonlySet<string> => {
  const seen = new Set<string>();
  const queue = [definition.start];
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (seen.has(next)) continue;
    seen.add(next);
    for (const edge of edgesFrom(definition, next)) if (edge.to !== undefined) queue.push(edge.to);
  }
  return seen;
};

/** Blocks that cannot be told apart, are named but not there, or contain themselves. */
const blockErrors = (definition: WorkflowDefinition): readonly string[] => {
  const errors: string[] = [];
  const parents = new Map<string, string | undefined>();
  for (const block of definition.blocks ?? []) {
    if (parents.has(block.id)) errors.push(`block "${block.id}" appears twice`);
    parents.set(block.id, block.block);
  }
  for (const step of definition.steps) {
    if (step.block !== undefined && !parents.has(step.block))
      errors.push(`"${step.id}" is in the block "${step.block}", which is not in blocks`);
  }
  for (const [id, parent] of parents) {
    if (parent !== undefined && !parents.has(parent))
      errors.push(`block "${id}" is in the block "${parent}", which is not in blocks`);
    const seen = new Set<string>();
    let above = parent;
    while (above !== undefined && above !== id && !seen.has(above)) {
      seen.add(above);
      above = parents.get(above);
    }
    if (above === id) errors.push(`block "${id}" contains itself`);
  }
  return errors;
};

/** Whether a step's instructions send the agent to Corvi's subagents (`corvi subagent create`,
 * "Corvi's `subagent` tool"), as the shipped review step's do. */
export const usesCorviSubagents = (step: Pick<WorkflowStep, "instructions">): boolean =>
  /\bcorvi(?:'s)?\s+`?subagents?\b/i.test(step.instructions);

/** A template's `step:` reference parses as an agent step with no instructions until it is resolved
 * against its step file, so the no-instructions warning means something only on a resolved
 * definition or a change's workflow (which holds whole copies); `checkTemplateText` gives the
 * warnings of a resolved template and none of an unresolved one. */
export const validateDefinition = (definition: WorkflowDefinition): WorkflowCheck => {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ids = new Set<string>();
  if (definition.steps.length === 0) errors.push("a workflow needs at least one step");
  for (const step of definition.steps) {
    if (ids.has(step.id)) errors.push(`step "${step.id}" appears twice`);
    ids.add(step.id);
  }
  if (definition.steps.length > 0 && !ids.has(definition.start)) {
    errors.push(`start: "${definition.start}" is not a step: name one, or connect Start to it`);
  }
  for (const edge of definition.edges) {
    if (!ids.has(edge.from)) errors.push(`an edge leaves "${edge.from}", which is not a step`);
    if (edge.to !== undefined && !ids.has(edge.to)) {
      errors.push(`an edge from "${edge.from}" goes to "${edge.to}", which is not a step`);
    }
  }
  for (const step of definition.steps) {
    const out = edgesFrom(definition, step.id);
    for (const { outcome } of out) {
      if (outcome !== undefined && step.outcomes !== undefined && !step.outcomes.includes(outcome))
        errors.push(`"${step.id}" has no outcome "${outcome}" (it has ${step.outcomes.join(", ")})`);
    }
    // Two outcomes may lead to the same step, told apart by their names.
    if (out.length < 2) continue;
    const outcomes = new Set<string>();
    for (const edge of out) {
      if (edge.outcome === undefined) {
        errors.push(
          `"${step.id}" has several ways out: the edge to ${edge.to === undefined ? "the end" : `"${edge.to}"`} needs an outcome name`,
        );
        continue;
      }
      if (outcomes.has(edge.outcome)) errors.push(`"${step.id}" has two "${edge.outcome}" outcomes`);
      outcomes.add(edge.outcome);
    }
  }
  errors.push(...blockErrors(definition));
  if (errors.length === 0) {
    const reached = reachableSteps(definition);
    for (const step of definition.steps) {
      if (!reached.has(step.id)) warnings.push(`nothing leads to "${step.id}" from the start`);
    }
    for (const step of definition.steps) {
      for (const way of waysOf(definition, step)) {
        if (way.edge === undefined)
          warnings.push(`the outcome "${way.outcome}" of "${step.id}" is not connected`);
      }
    }
    for (const step of definition.steps) {
      if (step.workflow === undefined && step.kind === "agent" && step.instructions === "") {
        warnings.push(`"${step.id}" is an agent step with no instructions`);
      }
    }
    // Under `harness` the agent is told to use its own in their place (`./guide`): nothing is lost.
    if (definition.subagents === "none") {
      for (const step of definition.steps) {
        if (step.kind === "agent" && usesCorviSubagents(step)) {
          warnings.push(
            `"${step.id}" delegates to a Corvi subagent, but the workflow says subagents: none: the agent does that part itself`,
          );
        }
      }
    }
  }
  return { errors, warnings };
};

/** A change's workflow is a definition plus a pointer that has to name one of its steps. */
export const validateChangeWorkflow = (workflow: ChangeWorkflow): WorkflowCheck => {
  const check = validateDefinition(workflow);
  const current = workflow.steps.some((step) => step.id === workflow.current)
    ? []
    : [`current: "${workflow.current}" is not a step`];
  return { errors: [...check.errors, ...current], warnings: check.warnings };
};
