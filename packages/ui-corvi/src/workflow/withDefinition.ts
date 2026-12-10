import type { ChangeWorkflow, WorkflowDefinition } from "@corvi/contracts/change-workflow";
import { startWithout } from "@corvi/change-workflow/transitions";

/** A change's workflow with an edited graph: the pointer follows a step that was renamed, and the
 * start moves on from one that was deleted: a change's workflow is saved with every edit, so it always
 * has one.
 *
 * The definition's optional settings are the edited ones: one the edit took away (questions set
 * back to the harness's own way, subagents to either) is gone, not kept from the workflow as it was. */
export const withDefinition = (workflow: ChangeWorkflow, next: WorkflowDefinition): ChangeWorkflow => {
  const ids = new Set(next.steps.map((step) => step.id));
  let current = workflow.current;
  if (!ids.has(current)) {
    const fresh = next.steps.filter((step) => !workflow.steps.some((old) => old.id === step.id));
    if (fresh.length === 1 && fresh[0] !== undefined) current = fresh[0].id;
  }
  const { questions: _questions, subagents: _subagents, blocks: _blocks, ...kept } = workflow;
  const start = ids.has(next.start) ? next.start : (startWithout(workflow, next.start) ?? next.start);
  return { ...kept, ...next, start, current };
};
