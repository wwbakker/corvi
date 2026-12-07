/** The one structural check every surface goes through — the page, the CLI, MCP, and a file
 * edited by hand — so a workflow that cannot be followed is never saved.
 *
 * Errors make a workflow unusable: no start, an edge to nowhere, two ways out of a step that
 * cannot be told apart. Warnings are worth a look but harmless: a step nothing reaches, an agent
 * step with no instructions for its agent to follow. */
import type { ChangeWorkflow, WorkflowDefinition, WorkflowEdge } from "./model.ts";

export type WorkflowCheck = {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
};

/** The edges out of one step, in file order. */
export const edgesFrom = (definition: WorkflowDefinition, step: string): readonly WorkflowEdge[] =>
  definition.edges.filter((edge) => edge.from === step);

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
    errors.push(`start: "${definition.start}" is not a step`);
  }
  for (const edge of definition.edges) {
    if (!ids.has(edge.from)) errors.push(`an edge leaves "${edge.from}", which is not a step`);
    if (edge.to !== undefined && !ids.has(edge.to)) {
      errors.push(`an edge from "${edge.from}" goes to "${edge.to}", which is not a step`);
    }
  }
  for (const step of definition.steps) {
    const out = edgesFrom(definition, step.id);
    const targets = new Set<string>();
    for (const edge of out) {
      if (edge.to === undefined) continue;
      if (targets.has(edge.to)) errors.push(`"${step.id}" has two edges to "${edge.to}"`);
      targets.add(edge.to);
    }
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
  if (errors.length === 0) {
    const reached = reachableSteps(definition);
    for (const step of definition.steps) {
      if (!reached.has(step.id)) warnings.push(`nothing leads to "${step.id}" from the start`);
    }
    for (const step of definition.steps) {
      if (step.kind === "agent" && step.instructions === "") {
        warnings.push(`"${step.id}" is an agent step with no instructions`);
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
