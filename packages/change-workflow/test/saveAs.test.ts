import { expect, test } from "bun:test";

import type { WorkflowSaveAsRequestDto } from "@corvi/contracts/change-workflow";
import { mergeWorkflowFiles, type WorkflowDiscovery, type WorkflowFileInput } from "../src/discovery.ts";
import type { ChangeWorkflow, WorkflowDefinition, WorkflowStep } from "../src/model.ts";
import {
  savedKey,
  stepFileOfStep,
  stepFileTaken,
  templateOfWorkflow,
  withStepFile,
  type SaveTarget,
} from "../src/saveAs.ts";
import { applyWorkflowOperation, startWorkflow } from "../src/transitions.ts";

const AT = "2026-12-10T10:00:00.000Z";
const WORKSPACE = "home";

const FEATURE = `
label: Feature
start: plan
steps:
  - { id: plan, step: plan, position: { x: 0, y: 0 } }
  - { id: review, label: Review, instructions: Review it., position: { x: 0, y: 150 } }
edges:
  - { from: plan, to: review }
`;

/** A template with a block of `feature`. */
const BOTH = `
label: Feature and complete
start: feature
steps:
  - { id: feature, workflow: feature, position: { x: 0, y: 0 } }
  - { id: complete, label: Complete, instructions: Complete it., position: { x: 0, y: 160 } }
edges:
  - { from: feature, to: complete }
`;

/** A template with a block of `both`, so with `feature` inside that. */
const OUTER = `
label: Outer
start: both
steps:
  - { id: both, workflow: both, position: { x: 0, y: 0 } }
`;

const stepFile = (instructions: string, where: Partial<WorkflowFileInput> = {}): WorkflowFileInput => ({
  id: "plan",
  source: "global",
  text: `---\nlabel: Plan\nkind: agent\n---\n${instructions}\n`,
  ...where,
});

const globalTemplate = (id: string, text: string): WorkflowFileInput => ({ id, source: "global", text });

const target = (request: Omit<WorkflowSaveAsRequestDto, "id"> & { id?: string }): SaveTarget => ({
  request: { id: "saved", ...request },
  changeWorkspace: WORKSPACE,
});

/** A change's workflow started from template `id` of the discovery. */
const started = (discovery: WorkflowDiscovery, id: string): ChangeWorkflow => {
  const found = discovery.templates.find((one) => one.id === id);
  if (found === undefined) throw new Error(JSON.stringify(discovery.skipped));
  return startWorkflow(found.definition, { template: id, by: "user", at: AT });
};

const stepIn = (definition: WorkflowDefinition, id: string): WorkflowStep | undefined =>
  definition.steps.find((one) => one.id === id);

test("a step still saying what its step file says points to it; an edited one is saved as a copy", () => {
  const discovery = mergeWorkflowFiles({
    templates: [globalTemplate("feature", FEATURE)],
    steps: [stepFile("Plan it.")],
  });
  const workflow = started(discovery, "feature");
  const saved = templateOfWorkflow(workflow, discovery, target({ scope: "global" }));
  expect(stepIn(saved, "plan")?.step).toBe("plan");
  // A step made in the workflow has no file to point to.
  expect(stepIn(saved, "review")?.step).toBeUndefined();

  const edited = applyWorkflowOperation(
    workflow,
    { op: "instructions", step: "plan", text: "Plan it another way." },
    { by: "user", at: AT },
  );
  if (edited._tag === "Failure") throw new Error(edited.failure.message);
  const copied = templateOfWorkflow(edited.success, discovery, target({ scope: "global" }));
  expect(stepIn(copied, "plan")).toMatchObject({ label: "Plan", instructions: "Plan it another way." });
  expect(stepIn(copied, "plan")?.step).toBeUndefined();
});

test("a step points only to the step file the saved template's scope reads", () => {
  /** Where the saved template's `plan` points, for a change whose step files are `steps`. */
  const planIn = (steps: readonly WorkflowFileInput[], save: SaveTarget): string | undefined => {
    const discovery = mergeWorkflowFiles({ templates: [globalTemplate("feature", FEATURE)], steps });
    return stepIn(templateOfWorkflow(started(discovery, "feature"), discovery, save), "plan")?.step;
  };
  const global = [stepFile("Plan it.")];
  // A global file is seen from every scope.
  expect(planIn(global, target({ scope: "global" }))).toBe("plan");
  expect(planIn(global, target({ scope: "workspace" }))).toBe("plan");
  expect(planIn(global, target({ scope: "repository", repository: "repo" }))).toBe("plan");
  // Another workspace's files are not this change's to compare with.
  expect(planIn(global, target({ scope: "workspace", workspace: "elsewhere" }))).toBeUndefined();

  // The change reads its workspace's file: a global template does not see it.
  const workspace = [...global, stepFile("Plan it here.", { source: "workspace", origin: WORKSPACE })];
  expect(planIn(workspace, target({ scope: "global" }))).toBeUndefined();
  expect(planIn(workspace, target({ scope: "workspace", workspace: WORKSPACE }))).toBe("plan");
  expect(planIn(workspace, target({ scope: "repository", repository: "repo" }))).toBe("plan");

  // The change reads a checkout's file: only a template of that checkout sees it.
  const checkout = [...workspace, stepFile("Plan it there.", { source: "repository", origin: "repo" })];
  expect(planIn(checkout, target({ scope: "repository", repository: "repo" }))).toBe("plan");
  expect(planIn(checkout, target({ scope: "repository", repository: "other" }))).toBeUndefined();
  expect(planIn(checkout, target({ scope: "workspace" }))).toBeUndefined();
  expect(planIn(checkout, target({ scope: "global" }))).toBeUndefined();
});

test("a block folds back to its template, unless that template is the saved one or contains it", () => {
  const discovery = mergeWorkflowFiles({
    templates: [
      globalTemplate("feature", FEATURE),
      globalTemplate("both", BOTH),
      globalTemplate("outer", OUTER),
    ],
    steps: [stepFile("Plan it.")],
  });
  const workflow = started(discovery, "outer");
  const blocksOf = (definition: WorkflowDefinition): readonly string[] =>
    definition.steps.flatMap((step) => (step.workflow === undefined ? [] : [`${step.id}:${step.workflow}`]));

  // Saved under another id, the outer block folds whole.
  expect(blocksOf(templateOfWorkflow(workflow, discovery, target({ scope: "global" })))).toEqual([
    "both:both",
  ]);
  // Saved as `both`, the block of `both` stays written out; the `feature` inside it folds on its own.
  const asBoth = templateOfWorkflow(workflow, discovery, target({ id: "both", scope: "global" }));
  expect(blocksOf(asBoth)).toEqual(["both.feature:feature"]);
  expect(asBoth.steps.map((step) => step.id)).toContain("both.complete");
  // Saved as `feature`, `both` contains it, if not directly: nothing folds, or `feature` would
  // contain itself.
  const asFeature = templateOfWorkflow(workflow, discovery, target({ id: "feature", scope: "global" }));
  expect(blocksOf(asFeature)).toEqual([]);
  expect(asFeature.steps.map((step) => step.id)).toEqual(
    expect.arrayContaining(["both.feature.plan", "both.feature.review", "both.complete"]),
  );
});

test("the key answered names the file written, in each scope", () => {
  expect(savedKey(target({ scope: "global" }))).toBe("global:saved");
  expect(savedKey(target({ scope: "workspace" }))).toBe(`workspace:${WORKSPACE}:saved`);
  expect(savedKey(target({ scope: "workspace", workspace: "elsewhere" }))).toBe("workspace:elsewhere:saved");
  expect(savedKey(target({ scope: "repository", repository: "repo" }))).toBe("repository:repo:saved");
});

test("a step saved as a step file keeps what it says, not where it sits", () => {
  expect(
    stepFileOfStep({
      id: "plan",
      step: "plan",
      label: "Plan",
      kind: "agent",
      halt: true,
      phase: "Ideation",
      outcomes: ["done"],
      instructions: "Plan it.",
      position: { x: 1, y: 2 },
      block: "feature",
    }),
  ).toEqual({
    label: "Plan",
    kind: "agent",
    halt: true,
    phase: "Ideation",
    outcomes: ["done"],
    instructions: "Plan it.",
  });
});

test("a step file is taken only by one of that id in the very scope the save writes to", () => {
  const files = [
    { id: "saved", scope: "workspace", workspace: WORKSPACE },
    { id: "saved", scope: "repository", repository: "repo" },
    { id: "other", scope: "global" },
  ];
  expect(stepFileTaken(files, target({ scope: "workspace" }))).toBe(true);
  expect(stepFileTaken(files, target({ scope: "workspace", workspace: WORKSPACE }))).toBe(true);
  expect(stepFileTaken(files, target({ scope: "repository", repository: "repo" }))).toBe(true);
  // Another workspace, another checkout, another scope or another id is free.
  expect(stepFileTaken(files, target({ scope: "workspace", workspace: "elsewhere" }))).toBe(false);
  expect(stepFileTaken(files, target({ scope: "repository", repository: "other" }))).toBe(false);
  expect(stepFileTaken(files, target({ scope: "global" }))).toBe(false);
  expect(stepFileTaken(files, target({ id: "other", scope: "global" }))).toBe(true);
});

test("a step saved as a step file remembers it; the other steps are left as they are", () => {
  const discovery = mergeWorkflowFiles({
    templates: [globalTemplate("feature", FEATURE)],
    steps: [stepFile("Plan it.")],
  });
  const workflow = started(discovery, "feature");
  const saved = withStepFile(workflow, "review", "my-review");
  expect(saved.steps.find((one) => one.id === "review")?.step).toBe("my-review");
  expect(saved.steps.find((one) => one.id === "plan")).toEqual(
    workflow.steps.find((one) => one.id === "plan"),
  );
  // Nothing to remember: the same workflow, so a caller can skip the write.
  expect(withStepFile(saved, "review", "my-review")).toBe(saved);
  expect(withStepFile(workflow, "missing", "my-review")).toBe(workflow);
});
