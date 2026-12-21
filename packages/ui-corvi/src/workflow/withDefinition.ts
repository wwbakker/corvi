import type { ChangeWorkflow, WorkflowDefinition } from "@corvi/contracts/change-workflow";
import { edgesFrom } from "@corvi/change-workflow/validate";

/** The start once steps are deleted: the nearest step left along the ways out of the old one, or the
 * first step there is when they lead to none. */
const startAmong = (workflow: ChangeWorkflow, next: WorkflowDefinition, ids: ReadonlySet<string>): string => {
  const path = [next.start];
  for (const id of path) {
    if (ids.has(id)) return id;
    for (const { to } of edgesFrom(workflow, id)) if (to !== undefined && !path.includes(to)) path.push(to);
  }
  return next.steps[0]?.id ?? next.start;
};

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
  return { ...kept, ...next, start: startAmong(workflow, next, ids), current };
};
