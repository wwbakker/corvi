import { expect, test } from "bun:test";

import type { ChangeWorkflow, WorkflowDefinition } from "@corvi/contracts/change-workflow";

import { removeSteps } from "../src/workflow/graph.ts";
import { withDefinition } from "../src/workflow/withDefinition.ts";

/** An edit of a change's workflow graph, applied to the workflow as it runs. */

const definition: WorkflowDefinition = {
  label: "Feature",
  instructions: "",
  start: "plan",
  steps: [
    { id: "plan", label: "Plan", kind: "agent", halt: false, instructions: "", position: { x: 0, y: 0 } },
  ],
  edges: [{ from: "plan" }],
};

const workflow: ChangeWorkflow = {
  ...definition,
  questions: "corvi",
  current: "plan",
  status: "running",
  active: true,
  history: [{ event: "start", step: "plan", by: "user", at: "2026-12-06T10:00:00.000Z" }],
};

test("an edit keeps where the workflow is, and takes the definition's settings as edited", () => {
  // Questions set back to the harness's own way: the edited definition no longer names it.
  const back = withDefinition(workflow, definition);
  expect("questions" in back).toBe(false);
  expect(back.current).toBe("plan");
  expect(back.history).toEqual(workflow.history);
  // And turned on, on a workflow that did not have it.
  expect(withDefinition(back, { ...definition, questions: "corvi" }).questions).toBe("corvi");
});

test("the pointer follows a renamed step", () => {
  const renamed = { ...definition, start: "design", steps: [{ ...definition.steps[0]!, id: "design" }] };
  expect(withDefinition(workflow, { ...renamed, edges: [{ from: "design" }] }).current).toBe("design");
});

test("the start moves on from a deleted step", () => {
  const step = (id: string): WorkflowDefinition["steps"][number] => ({ ...definition.steps[0]!, id });
  const startAfterDeleting = (edges: WorkflowDefinition["edges"]): string => {
    const before = {
      ...workflow,
      current: "c",
      steps: [step("a"), step("plan"), step("b"), step("c")],
      edges,
    };
    return withDefinition(before, removeSteps(before, ["plan"])).start;
  };
  expect(startAfterDeleting([{ from: "plan", to: "b" }])).toBe("b");
  // Several ways out: the first that leads to another step, past the end and the step itself.
  expect(
    startAfterDeleting([
      { from: "plan", outcome: "dropped" },
      { from: "plan", to: "plan", outcome: "again" },
      { from: "plan", to: "c", outcome: "small" },
      { from: "plan", to: "b", outcome: "large" },
    ]),
  ).toBe("c");
  // It led to no step: the first one there is.
  expect(startAfterDeleting([{ from: "plan" }])).toBe("a");
});

test("the start moves past every deleted step, to the nearest one left", () => {
  const step = (id: string): WorkflowDefinition["steps"][number] => ({ ...definition.steps[0]!, id });
  const before = {
    ...workflow,
    current: "d",
    steps: ["a", "plan", "b", "c", "d"].map(step),
    edges: [
      { from: "plan", to: "b", outcome: "small" },
      { from: "plan", to: "c", outcome: "large" },
      { from: "b", to: "plan", outcome: "again" },
      { from: "b", to: "d", outcome: "done" },
      { from: "c", to: "d" },
    ],
  };
  const startWithout = (...ids: string[]): string => withDefinition(before, removeSteps(before, ids)).start;
  expect(startWithout("plan", "b")).toBe("c");
  expect(startWithout("plan", "b", "c")).toBe("d");
  // Deleted steps that only lead to each other: the first step there is.
  const loop = { ...before, edges: before.edges.filter((edge) => edge.to !== "d" && edge.to !== "c") };
  expect(withDefinition(loop, removeSteps(loop, ["plan", "b"])).start).toBe("a");
  // Their connections go with them, and the others stay.
  expect(removeSteps(before, ["plan", "b"]).edges).toEqual([{ from: "c", to: "d" }]);
});
