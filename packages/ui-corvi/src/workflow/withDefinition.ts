import type { ChangeWorkflow, WorkflowDefinition } from "@corvi/contracts/change-workflow";

/** A change's workflow with an edited graph: the pointer follows a step that was renamed.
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
  return { ...kept, ...next, current };
};
