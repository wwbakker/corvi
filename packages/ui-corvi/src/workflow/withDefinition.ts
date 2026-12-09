import type { ChangeWorkflow, WorkflowDefinition } from "@corvi/contracts/change-workflow";

/** The start of an edited graph. When the edit deleted it, the first step it led to that is still
 * there, or else the first step: a change's workflow is saved with every edit, so it always has one. */
const startOf = (workflow: ChangeWorkflow, next: WorkflowDefinition): string => {
  const ids = new Set(next.steps.map((step) => step.id));
  if (ids.has(next.start)) return next.start;
  const after = workflow.edges.find(
    (edge) => edge.from === next.start && edge.to !== undefined && ids.has(edge.to),
  );
  return after?.to ?? next.steps[0]?.id ?? next.start;
};

/** A change's workflow with an edited graph: the pointer follows a step that was renamed, and the
 * start moves on from one that was deleted.
 *
 * The definition's optional settings are the edited ones: one the edit took away (questions set
 * back to the harness's own way) is gone, not kept from the workflow as it was. */
export const withDefinition = (workflow: ChangeWorkflow, next: WorkflowDefinition): ChangeWorkflow => {
  const ids = new Set(next.steps.map((step) => step.id));
  let current = workflow.current;
  if (!ids.has(current)) {
    const fresh = next.steps.filter((step) => !workflow.steps.some((old) => old.id === step.id));
    if (fresh.length === 1 && fresh[0] !== undefined) current = fresh[0].id;
  }
  const { questions: _questions, blocks: _blocks, ...kept } = workflow;
  return { ...kept, ...next, start: startOf(workflow, next), current };
};
