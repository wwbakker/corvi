import { expect, test } from "bun:test";
import { Result } from "effect";

import {
  blocksAround,
  collapseBlocks,
  endingsOf,
  expandBlocks,
  extractBlock,
  qualifiedLabelOf,
  writeOutBlock,
} from "../src/blocks.ts";
import { mergeWorkflowFiles, type WorkflowDiscovery, type WorkflowFileInput } from "../src/discovery.ts";
import { renderWorkflowOverview, renderWorkflowStep } from "../src/guide.ts";
import {
  definitionOfWorkflow,
  parseChangeWorkflow,
  parseWorkflowDefinition,
  serializeChangeWorkflow,
  serializeWorkflowDefinition,
  type ChangeWorkflow,
  type WorkflowDefinition,
} from "../src/model.ts";
import { applyWorkflowOperation, startWorkflow, type WorkflowOperation } from "../src/transitions.ts";
import { validateDefinition } from "../src/validate.ts";

const AT = "2026-12-09T10:00:00.000Z";

/** A workflow that loops inside and ends one way, with instructions of its own. */
const FEATURE = `
label: Feature
instructions: Commit between steps.
start: plan
steps:
  - { id: plan, step: plan, position: { x: 10, y: 0 } }
  - { id: review, label: Review, instructions: Review it., position: { x: 0, y: 150 } }
edges:
  - { from: plan, to: review }
  - { from: review, to: plan, outcome: changes-requested }
  - { from: review, outcome: approved }
`;

const FEATURE_AND_COMPLETE = `
label: Feature and complete
start: feature
steps:
  - { id: feature, workflow: feature, position: { x: 0, y: 0 } }
  - { id: complete, label: Complete, instructions: Complete it., position: { x: 0, y: 160 } }
edges:
  - { from: feature, to: complete }
`;

const PLAN: WorkflowFileInput = { id: "plan", source: "builtin", text: "---\nlabel: Plan\n---\nPlan it.\n" };

const template = (
  id: string,
  text: string,
  where: Partial<Omit<WorkflowFileInput, "id" | "text">> = {},
): WorkflowFileInput => ({ id, source: "builtin", text, ...where });

const discover = (...templates: readonly WorkflowFileInput[]): WorkflowDiscovery =>
  mergeWorkflowFiles({ templates, steps: [PLAN] });

const expanded = (discovery: WorkflowDiscovery, id: string): WorkflowDefinition => {
  const found = discovery.templates.find((one) => one.id === id);
  if (found === undefined) throw new Error(JSON.stringify(discovery.skipped));
  return found.definition;
};

const reasonsFor = (discovery: WorkflowDiscovery, id: string): readonly string[] =>
  discovery.skippedTemplates.find((one) => one.key === `builtin:${id}`)?.reasons ?? [];

const composed = (): WorkflowDefinition =>
  expanded(discover(template("feature", FEATURE), template("both", FEATURE_AND_COMPLETE)), "both");

/** The templates of a discovery by id: a simplified stand-in for save-as's lookup, which also keeps
 * to the saved template's scope and refuses the saved one and any template that contains it,
 * however deep (test/saveAs.test.ts). */
const lookupIn = (discovery: WorkflowDiscovery) => (id: string) => {
  const found = discovery.templates.find((one) => one.id === id);
  return found === undefined ? undefined : { definition: found.definition };
};

const apply = (workflow: ChangeWorkflow, operation: WorkflowOperation): ChangeWorkflow => {
  const next = applyWorkflowOperation(workflow, operation, { by: "agent", at: AT });
  if (Result.isFailure(next)) throw new Error(next.failure.message);
  return next.success;
};

test("a block's steps are copied in under its id, entered at its start and left by its one way out", () => {
  const definition = composed();
  expect(definition.start).toBe("feature.plan");
  expect(definition.steps.map((step) => [step.id, step.label, step.step, step.block])).toEqual([
    ["feature.plan", "Plan", "plan", "feature"],
    ["feature.review", "Review", undefined, "feature"],
    ["complete", "Complete", undefined, undefined],
  ]);
  expect(definition.edges).toEqual([
    { from: "feature.plan", to: "feature.review" },
    { from: "feature.review", to: "feature.plan", outcome: "changes-requested" },
    { from: "feature.review", to: "complete", outcome: "approved" },
  ]);
  expect(definition.blocks).toEqual([
    { id: "feature", workflow: "feature", label: "Feature", instructions: "Commit between steps." },
  ]);
  // The step under the block is still under the block's last step.
  const row = (id: string): number => definition.steps.find((step) => step.id === id)!.position.y;
  expect(row("complete")).toBeGreaterThan(row("feature.review"));
});

test("a change goes through a block and on to the step after it", () => {
  let workflow = startWorkflow(composed(), { by: "user", at: AT });
  workflow = apply(workflow, { op: "done" });
  workflow = apply(workflow, { op: "done", outcome: "changes-requested" });
  expect(workflow.current).toBe("feature.plan");
  workflow = apply(workflow, { op: "done" });
  workflow = apply(workflow, { op: "done", outcome: "approved" });
  expect(workflow.current).toBe("complete");
  expect(apply(workflow, { op: "done" }).status).toBe("finished");
});

test("a block with no way out ends the workflow, as its own endings do", () => {
  const definition = expanded(
    discover(
      template("feature", FEATURE),
      template(
        "prepared",
        "steps: [{ id: prepare, instructions: x }, { id: build, workflow: feature }]\nedges: [{ from: prepare, to: build }]\n",
      ),
    ),
    "prepared",
  );
  expect(definition.edges[0]).toEqual({ from: "prepare", to: "build.plan" });
  expect(endingsOf(definition)).toEqual([{ step: "build.review", outcome: "approved" }]);
});

const TRIAGE = `
label: Triage
steps: [{ id: look, instructions: Look. }]
edges: [{ from: look, outcome: bug }, { from: look, outcome: question }]
`;

const routed = (edges: string): string =>
  `steps: [{ id: triage, workflow: triage }, { id: fix, instructions: x }, { id: answer, instructions: x }]\nedges: ${edges}\n`;

test("a block's named ways out take the endings of that name", () => {
  const definition = expanded(
    discover(
      template("triage", TRIAGE),
      template(
        "routed",
        routed("[{ from: triage, to: fix, outcome: bug }, { from: triage, to: answer, outcome: question }]"),
      ),
    ),
    "routed",
  );
  expect(definition.edges).toEqual([
    { from: "triage.look", to: "fix", outcome: "bug" },
    { from: "triage.look", to: "answer", outcome: "question" },
  ]);
});

test("two endings of one step can follow a block's one way out", () => {
  const definition = expanded(
    discover(template("triage", TRIAGE), template("routed", routed("[{ from: triage, to: fix }]"))),
    "routed",
  );
  expect(definition.edges).toEqual([
    { from: "triage.look", to: "fix", outcome: "bug" },
    { from: "triage.look", to: "fix", outcome: "question" },
  ]);
  // The same two ways without different names still cannot be told apart.
  const same = { ...definition, edges: definition.edges.map((edge) => ({ ...edge, outcome: "bug" })) };
  expect(validateDefinition(same).errors).toEqual(['"triage.look" has two "bug" outcomes']);
});

test("two outcomes to one step are kept apart when a step is removed or disconnected", () => {
  const parsed = parseChangeWorkflow(
    "steps: [{ id: s, instructions: x }, { id: x, instructions: x }, { id: y, instructions: x }]\nedges: [{ from: s, to: y, outcome: a }, { from: s, to: x, outcome: b }, { from: x, to: y }]\n",
  );
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  const both = apply(parsed.success, { op: "remove", step: "x" });
  expect(both.edges).toEqual([
    { from: "s", to: "y", outcome: "a" },
    { from: "s", to: "y", outcome: "b" },
  ]);
  const refused = applyWorkflowOperation(
    both,
    { op: "disconnect", from: "s", to: "y" },
    { by: "agent", at: AT },
  );
  expect(Result.isFailure(refused) && refused.failure).toEqual({
    reason: "needs-outcome",
    message: '"s" leads to "y" by several outcomes, name one: a, b',
  });
  expect(apply(both, { op: "disconnect", from: "s", to: "y", outcome: "a" }).edges).toEqual([
    { from: "s", to: "y", outcome: "b" },
  ]);
});

test("a step that only leads to itself is removed with its ways in", () => {
  const parsed = parseChangeWorkflow(
    "steps: [{ id: s, instructions: x }, { id: x, instructions: x }]\nedges: [{ from: s, to: x }, { from: x, to: x }]\n",
  );
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  const removed = apply(parsed.success, { op: "remove", step: "x" });
  expect(removed.steps.map((step) => step.id)).toEqual(["s"]);
  expect(removed.edges).toEqual([]);
});

test("a block's outcome no way out takes is one that is not connected", () => {
  const discovery = discover(
    template("triage", TRIAGE),
    template("partly", routed("[{ from: triage, to: fix, outcome: bug }]")),
  );
  const definition = expanded(discovery, "partly");
  expect(definition.edges).toEqual([{ from: "triage.look", to: "fix", outcome: "bug" }]);
  expect(definition.steps[0]?.outcomes).toEqual(["bug", "question"]);
  expect(validateDefinition(definition).warnings).toContain(
    'the outcome "question" of "triage.look" is not connected',
  );
  // It still is the template's block, so it folds back with the one way out it has.
  const collapsed = collapseBlocks(definition, lookupIn(discovery));
  expect(collapsed.steps[0]?.workflow).toBe("triage");
  expect(collapsed.edges).toEqual([{ from: "triage", to: "fix", outcome: "bug" }]);
});

test("ways out that do not fit how the inner workflow ends are named", () => {
  const discovery = discover(
    template("triage", TRIAGE),
    template("open", "steps: [{ id: only, instructions: x }]\n"),
    template("wrong", routed("[{ from: triage, to: fix, outcome: bug }, { from: triage, outcome: typo }]")),
    template("unnamed", "steps: [{ id: a, workflow: open }]\nedges: [{ from: a, outcome: done }]\n"),
  );
  expect(reasonsFor(discovery, "wrong")).toEqual([
    '"triage": the workflow "triage" never ends with "typo" (it ends with "bug", "question")',
  ]);
  expect(reasonsFor(discovery, "unnamed")).toEqual([
    '"a": the workflow "open" never ends with "done"',
    '"a": the workflow "open" can end at "only" without an outcome, so the block can have only one, unnamed way out',
  ]);
});

const NESTED = `
label: Nested
instructions: Say what you did.
steps:
  - { id: all, workflow: both }
  - { id: after, instructions: x, position: { x: 0, y: 200 } }
edges: [{ from: all, to: after }]
`;

test("blocks nest, each step knowing the blocks around it", () => {
  const discovery = discover(
    template("nested", NESTED),
    template("both", FEATURE_AND_COMPLETE),
    template("feature", FEATURE),
  );
  const definition = expanded(discovery, "nested");
  expect(definition.start).toBe("all.feature.plan");
  expect(definition.steps.map((step) => [step.id, step.block])).toEqual([
    ["all.feature.plan", "all.feature"],
    ["all.feature.review", "all.feature"],
    ["all.complete", "all"],
    ["after", undefined],
  ]);
  expect(blocksAround(definition, "all.feature.plan").map((block) => block.id)).toEqual([
    "all",
    "all.feature",
  ]);
  expect(qualifiedLabelOf(definition, "all.feature.plan")).toBe("Feature and complete › Feature › Plan");
  expect(qualifiedLabelOf(definition, "after")).toBe("after");
  expect(definition.edges).toContainEqual({ from: "all.complete", to: "after" });
});

test("a template that contains itself, or points to one that is missing or broken, says so", () => {
  const discovery = discover(
    template("a", "steps: [{ id: b, workflow: b }]\n"),
    template("b", "steps: [{ id: a, workflow: a }]\n"),
    template("gone", "steps: [{ id: x, workflow: nowhere }]\n"),
    template("broken", "steps: [{ id: x, step: nowhere }]\n"),
    template("outer", "steps: [{ id: x, workflow: broken }]\n"),
    template("feature", FEATURE),
  );
  expect(discovery.templates.map((one) => one.id)).toEqual(["feature"]);
  expect(reasonsFor(discovery, "a").join()).toContain("it contains itself (a → b → a)");
  expect(reasonsFor(discovery, "b").join()).toContain("contains itself");
  expect(reasonsFor(discovery, "gone")).toEqual(['steps[0].workflow: no workflow template "nowhere"']);
  expect(reasonsFor(discovery, "outer")).toEqual([
    'steps[0].workflow: the workflow template "broken" cannot be used: steps[0].step: no workflow step "nowhere"',
  ]);
});

test("an inner template that does not read says why, unless a less specific one does", () => {
  const unreadable = "steps: 5\n";
  const outer = template("outer", "steps: [{ id: x, workflow: inner }]\n");
  expect(reasonsFor(discover(outer, template("inner", unreadable)), "outer")).toEqual([
    'steps[0].workflow: the workflow template "inner" cannot be used: steps: a list',
  ]);
  const inWorkspace = template("inner", unreadable, { source: "workspace", origin: "ws" });
  expect(expanded(discover(outer, template("inner", FEATURE), inWorkspace), "outer").start).toBe("x.plan");
});

test("a block reads the most specific template, but never another checkout's", () => {
  const labelled = (label: string): string => `label: ${label}\nsteps: [{ id: s, instructions: x }]\n`;
  const outer = "steps: [{ id: inner, workflow: inner }]\n";
  const blockLabel = (discovery: WorkflowDiscovery): string | undefined =>
    expanded(discovery, "outer").blocks?.[0]?.label;
  const one = template("inner", labelled("One"), { source: "repository", origin: "one" });
  const builtin = template("inner", labelled("Built-in"));
  expect(blockLabel(discover(template("outer", outer), builtin, one))).toBe("One");
  const two = template("outer", outer, { source: "repository", origin: "two" });
  expect(blockLabel(discover(two, builtin, one))).toBe("Built-in");
});

test("a block takes nothing but its id and position from the template, and never stands in a change", () => {
  const parsed = parseWorkflowDefinition(
    "steps:\n  - { id: a, workflow: feature, label: Mine }\n  - { id: b, workflow: feature, step: plan }\n",
  );
  expect(Result.isFailure(parsed) && parsed.failure.reasons).toEqual([
    'steps[0].label: not allowed with workflow (it comes from the workflow template "feature")',
    "steps[1]: step or workflow, not both (a workflow step, or a whole workflow template)",
  ]);
  const inChange = parseChangeWorkflow("steps: [{ id: a, workflow: feature }]\n");
  expect(Result.isFailure(inChange) && inChange.failure.reasons).toEqual([
    "steps[0].workflow: only a workflow template points to another one; a change's workflow holds its steps",
  ]);
});

test("a template's block and a change's blocks round-trip through their files", () => {
  const written = parseWorkflowDefinition(FEATURE_AND_COMPLETE);
  if (Result.isFailure(written)) throw new Error(written.failure.reasons.join("; "));
  const text = serializeWorkflowDefinition(written.success);
  expect(text).toContain("  - id: feature\n    workflow: feature\n    position:");
  expect(parseWorkflowDefinition(text)).toEqual(written);

  const workflow = startWorkflow(composed(), { by: "user", at: AT });
  const reread = parseChangeWorkflow(serializeChangeWorkflow(workflow));
  expect(Result.isSuccess(reread) && reread.success).toEqual(workflow);
  // A block whose steps are all gone goes with them.
  const emptied = { ...workflow, steps: workflow.steps.filter((step) => step.block === undefined) };
  expect(serializeChangeWorkflow(emptied)).not.toContain("blocks:");
});

test("a block that is named but not there, twice there, or inside itself is an error", () => {
  const definition = composed();
  const block = definition.blocks![0]!;
  const errorsWith = (blocks: WorkflowDefinition["blocks"]): readonly string[] =>
    validateDefinition({ ...definition, blocks: blocks ?? [] }).errors;
  expect(errorsWith([])).toEqual([
    '"feature.plan" is in the block "feature", which is not in blocks',
    '"feature.review" is in the block "feature", which is not in blocks',
  ]);
  expect(errorsWith([block, block])).toEqual(['block "feature" appears twice']);
  expect(errorsWith([{ ...block, block: "feature" }])).toEqual(['block "feature" contains itself']);
});

test("the guide says which block a step is in, and gives its instructions to its steps only", () => {
  let workflow = startWorkflow(composed(), { by: "user", at: AT });
  const same = (text: string): string => text;
  const overview = renderWorkflowOverview(workflow, same);
  expect(overview).toContain('  feature: "Feature" (from template feature)\n      Commit between steps.');
  expect(overview).toContain('> feature.plan: "Plan" (agent step, in block feature, start)');
  expect(renderWorkflowStep(workflow, same)).toContain(
    'Instructions for every step of "Feature":\n  Commit between steps.\n\nInstructions:\n  Plan it.',
  );
  workflow = apply(workflow, { op: "jump", step: "complete" });
  expect(renderWorkflowStep(workflow, same)).not.toContain("Commit between steps.");
});

test("a step added between two steps of a block joins it; one added after the block does not", () => {
  const workflow = startWorkflow(composed(), { by: "user", at: AT });
  const add = (after: string): string | undefined => {
    const next = applyWorkflowOperation(
      workflow,
      { op: "add", template: "check", after },
      {
        by: "user",
        at: AT,
        stepTemplate: {
          id: "check",
          step: { label: "Check", kind: "agent", halt: false, instructions: "x" },
        },
      },
    );
    if (Result.isFailure(next)) throw new Error(next.failure.message);
    return next.success.steps.find((step) => step.id === "check")?.block;
  };
  expect(add("feature.plan")).toBe("feature");
  expect(add("complete")).toBeUndefined();
});

test("steps that still are their template fold back into the block, where they were", () => {
  const discovery = discover(
    template("nested", NESTED),
    template("both", FEATURE_AND_COMPLETE),
    template("feature", FEATURE),
    template("triage", TRIAGE),
    template(
      "routed",
      routed("[{ from: triage, to: fix, outcome: bug }, { from: triage, to: answer, outcome: question }]"),
    ),
    template("again", "steps: [{ id: f, workflow: feature }]\nedges: [{ from: f, to: f }]\n"),
  );
  const collapsed = (id: string): WorkflowDefinition =>
    collapseBlocks(
      definitionOfWorkflow(startWorkflow(expanded(discovery, id), { by: "user", at: AT })),
      lookupIn(discovery),
    );
  const both = collapsed("both");
  expect(both.start).toBe("feature");
  expect(both.steps.map((step) => [step.id, step.workflow, step.position])).toEqual([
    ["feature", "feature", { x: 0, y: 0 }],
    ["complete", undefined, { x: 0, y: 160 }],
  ]);
  expect(both.edges).toEqual([{ from: "feature", to: "complete" }]);
  expect(both.blocks).toBeUndefined();
  expect(collapsed("nested").steps.map((step) => [step.id, step.workflow])).toEqual([
    ["all", "both"],
    ["after", undefined],
  ]);
  expect(collapsed("routed").edges).toEqual([
    { from: "triage", to: "fix", outcome: "bug" },
    { from: "triage", to: "answer", outcome: "question" },
  ]);
  expect(collapsed("again").edges).toEqual([{ from: "f", to: "f" }]);
});

test("an edited block stays written out, and a block inside it still folds", () => {
  const discovery = discover(
    template("nested", NESTED),
    template("both", FEATURE_AND_COMPLETE),
    template("feature", FEATURE),
  );
  const nested = expanded(discovery, "nested");
  const edited = {
    ...nested,
    steps: nested.steps.map((step) =>
      step.id === "all.complete" ? { ...step, instructions: "Complete it, then tell me." } : step,
    ),
  };
  const collapsed = collapseBlocks(edited, lookupIn(discovery));
  expect(collapsed.steps.map((step) => [step.id, step.workflow, step.block])).toEqual([
    ["all.feature", "feature", "all"],
    ["all.complete", undefined, "all"],
    ["after", undefined, undefined],
  ]);
  expect(collapsed.blocks?.map((block) => block.id)).toEqual(["all"]);
  // Written as a template and read again, it is the graph that was saved.
  const saved = discover(
    template("saved", serializeWorkflowDefinition(collapsed)),
    template("feature", FEATURE),
  );
  const again = expanded(saved, "saved");
  expect(again.steps.map((step) => [step.id, step.block, step.instructions])).toEqual(
    edited.steps.map((step) => [step.id, step.block, step.instructions]),
  );

  // A connection into the middle of a block, or new instructions on it, are edits too.
  const both = expanded(discovery, "both");
  const entered = { ...both, edges: [...both.edges, { from: "complete", to: "feature.review" }] };
  expect(collapseBlocks(entered, lookupIn(discovery))).toEqual(entered);
  const told = { ...both, blocks: both.blocks!.map((block) => ({ ...block, instructions: "Other." })) };
  expect(collapseBlocks(told, lookupIn(discovery))).toEqual(told);
  // …and so is a template that is not there to point to.
  expect(collapseBlocks(both, () => undefined)).toEqual(both);
});

test("the outer template says where work is delegated, also once saved back as a template", () => {
  const discovery = discover(
    template("feature", `subagents: none\n${FEATURE}`),
    template("both", `subagents: corvi\n${FEATURE_AND_COMPLETE}`),
    template("silent", FEATURE_AND_COMPLETE),
  );
  // A block's own setting is ignored, whether or not the outer one says anything.
  expect(expanded(discovery, "silent").subagents).toBeUndefined();
  const workflow = startWorkflow(expanded(discovery, "both"), { by: "user", at: AT });
  expect(workflow.subagents).toBe("corvi");
  const saved = collapseBlocks(definitionOfWorkflow(workflow), lookupIn(discovery));
  expect(saved.steps.map((step) => step.id)).toEqual(["feature", "complete"]);
  expect(serializeWorkflowDefinition(saved)).toContain("subagents: corvi\n");
});

/** A template read as the editor has it: its own text, references left as they are. */
const read = (text: string): WorkflowDefinition => {
  const parsed = parseWorkflowDefinition(text);
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  return parsed.success;
};

const LONG = `
label: Long
start: plan
steps:
  - { id: plan, step: plan, position: { x: 0, y: 0 } }
  - { id: build, label: Build, instructions: Build it., position: { x: 0, y: 100 } }
  - { id: review, label: Review, instructions: Review it., outcomes: [approved, changes-requested], position: { x: 0, y: 200 } }
  - { id: ship, label: Ship, instructions: Ship it., position: { x: 0, y: 300 } }
edges:
  - { from: plan, to: build }
  - { from: build, to: review }
  - { from: review, to: build, outcome: changes-requested }
  - { from: review, to: ship, outcome: approved }
`;

const names = { block: "work", workflow: "work", label: "Work" };

test("chosen steps become a template of their own, and a block pointing to it takes their place", () => {
  const long = read(LONG);
  const made = extractBlock(long, ["build", "review"], names);
  if ("reasons" in made) throw new Error(made.reasons.join("; "));
  expect(made.template.start).toBe("build");
  expect(made.template.steps.map((step) => [step.id, step.position])).toEqual([
    ["build", { x: 0, y: 0 }],
    ["review", { x: 0, y: 100 }],
  ]);
  expect(made.template.edges).toEqual([
    { from: "build", to: "review" },
    { from: "review", to: "build", outcome: "changes-requested" },
    { from: "review", outcome: "approved" },
  ]);
  expect(made.definition.steps.map((step) => [step.id, step.workflow, step.step])).toEqual([
    ["plan", undefined, "plan"],
    ["work", "work", undefined],
    ["ship", undefined, undefined],
  ]);
  expect(made.definition.edges).toEqual([
    { from: "plan", to: "work" },
    { from: "work", to: "ship" },
  ]);
  expect(made.definition.blocks).toBeUndefined();
  // The block stands where the chosen steps began, and the step under them moves up by what they took.
  expect(made.definition.steps.map((step) => step.position)).toEqual([
    { x: 0, y: 0 },
    { x: 0, y: 100 },
    { x: 0, y: 200 },
  ]);
  // Written in the template's file, the block is only a pointer.
  expect(serializeWorkflowDefinition(made.definition)).toContain("workflow: work");
  // Written out again, it is the same graph, framed.
  const again = expandBlocks(made.definition, () => ({ definition: made.template }));
  expect(again.value.edges).toEqual([
    { from: "plan", to: "work.build" },
    { from: "work.build", to: "work.review" },
    { from: "work.review", to: "work.build", outcome: "changes-requested" },
    { from: "work.review", to: "ship", outcome: "approved" },
  ]);
});

test("the start can be chosen, and named ways out to different steps stay apart", () => {
  const long = read(LONG);
  const first = extractBlock(long, ["plan", "build", "review"], names);
  if ("reasons" in first) throw new Error(first.reasons.join("; "));
  expect(first.definition.start).toBe("work");
  expect(first.template.start).toBe("plan");
  expect(first.definition.edges).toEqual([{ from: "work", to: "ship" }]);
  // The review alone: its two outcomes lead to two different steps.
  const review = extractBlock(long, ["review"], names);
  if ("reasons" in review) throw new Error(review.reasons.join("; "));
  expect(review.definition.edges).toEqual([
    { from: "plan", to: "build" },
    { from: "build", to: "work" },
    { from: "work", to: "build", outcome: "changes-requested" },
    { from: "work", to: "ship", outcome: "approved" },
  ]);
  const routed = read(`
start: triage
steps:
  - { id: triage, label: Triage, instructions: Sort it., outcomes: [bug, question], position: { x: 0, y: 0 } }
  - { id: fix, label: Fix, instructions: Fix it., position: { x: 0, y: 100 } }
  - { id: answer, label: Answer, instructions: Answer it., position: { x: 200, y: 100 } }
edges:
  - { from: triage, to: fix, outcome: bug }
  - { from: triage, to: answer, outcome: question }
`);
  const made = extractBlock(routed, ["triage"], names);
  if ("reasons" in made) throw new Error(made.reasons.join("; "));
  expect(made.definition.edges).toEqual([
    { from: "work", to: "fix", outcome: "bug" },
    { from: "work", to: "answer", outcome: "question" },
  ]);
});

test("steps that would not work as one block are refused, with why", () => {
  const long = read(LONG);
  const reasons = (ids: readonly string[], as = names): string => {
    const made = extractBlock(long, ids, as);
    return "reasons" in made ? made.reasons.join("; ") : "made";
  };
  expect(reasons([])).toContain("choose the steps");
  expect(reasons(["build", "ship"])).toContain("one way in");
  // The loop back from review enters at build, while the start enters at plan.
  expect(reasons(["plan", "build"])).toContain("one way in");
  expect(reasons(["build"], { ...names, block: "plan" })).toContain("another step");
  // Build and the step without a way out: build's way out goes on to review, ship's ends the
  // workflow, and a block's one unnamed way out cannot do both.
  const ending = read(`
start: a
steps:
  - { id: a, label: A, instructions: A., position: { x: 0, y: 0 } }
  - { id: b, label: B, instructions: B., position: { x: 0, y: 100 } }
  - { id: c, label: C, instructions: C., position: { x: 0, y: 200 } }
  - { id: d, label: D, instructions: D., position: { x: 0, y: 300 } }
edges:
  - { from: a, to: b, outcome: one }
  - { from: a, to: c, outcome: two }
  - { from: b, to: d }
`);
  const made = extractBlock(ending, ["a", "b", "c"], names);
  expect("reasons" in made && made.reasons).toEqual([
    '"c" ends the workflow while "b" goes on to "d": inside a block it would go on too',
  ]);
  // Two steps end with the same outcome, but lead to different places: a block's "done" leads one way.
  const clash = read(`
start: a
steps:
  - { id: a, label: A, instructions: A., outcomes: [left, right], position: { x: 0, y: 0 } }
  - { id: b, label: B, instructions: B., position: { x: 0, y: 100 } }
  - { id: c, label: C, instructions: C., position: { x: 200, y: 100 } }
  - { id: x, label: X, instructions: X., position: { x: 0, y: 200 } }
  - { id: y, label: Y, instructions: Y., position: { x: 200, y: 200 } }
edges:
  - { from: a, to: b, outcome: left }
  - { from: a, to: c, outcome: right }
  - { from: b, to: x, outcome: done }
  - { from: c, to: y, outcome: done }
`);
  const clashed = extractBlock(clash, ["a", "b", "c"], names);
  expect("reasons" in clashed && clashed.reasons).toEqual([
    '"done" leads to "x" and to "y", and a block\'s outcome leads one way',
  ]);
});

test("a block written out here goes along whole into the new template, or is refused", () => {
  const both = read(`
label: Both
start: feature.plan
steps:
  - { id: feature.plan, step: plan, block: feature, position: { x: 0, y: 40 } }
  - { id: feature.review, block: feature, label: Review, instructions: Review it., position: { x: 0, y: 190 } }
  - { id: complete, label: Complete, instructions: Complete it., position: { x: 0, y: 300 } }
edges:
  - { from: feature.plan, to: feature.review }
  - { from: feature.review, to: complete }
blocks:
  - { id: feature, workflow: feature, label: Feature }
`);
  expect(extractBlock(both, ["feature.plan"], names)).toEqual({
    reasons: ['choose all the steps of the block "Feature", or none of them'],
  });
  const made = extractBlock(both, ["feature.plan", "feature.review"], names);
  if ("reasons" in made) throw new Error(made.reasons.join("; "));
  expect(made.template.blocks).toEqual([
    { id: "feature", workflow: "feature", label: "Feature", instructions: "" },
  ]);
  expect(made.definition.blocks).toBeUndefined();
  expect(made.definition.steps.map((step) => step.id)).toEqual(["work", "complete"]);
});

test("a block written out in place is framed, and another block on the same template stays a pointer", () => {
  const discovery = discover(template("feature", FEATURE));
  const twice = read(`
label: Twice
start: first
steps:
  - { id: first, workflow: feature, position: { x: 0, y: 0 } }
  - { id: second, workflow: feature, position: { x: 0, y: 100 } }
edges:
  - { from: first, to: second }
`);
  const written = writeOutBlock(twice, "first", lookupIn(discovery));
  expect(written.reasons).toEqual([]);
  expect(written.value.start).toBe("first.plan");
  expect(written.value.steps.map((step) => [step.id, step.workflow, step.block])).toEqual([
    ["first.plan", undefined, "first"],
    ["first.review", undefined, "first"],
    ["second", "feature", undefined],
  ]);
  expect(written.value.edges).toContainEqual({ from: "first.review", to: "second", outcome: "approved" });
  expect(written.value.blocks).toEqual([
    { id: "first", workflow: "feature", label: "Feature", instructions: "Commit between steps." },
  ]);
  // The written-out step still points to its step file.
  expect(serializeWorkflowDefinition(written.value)).toContain("step: plan");
  expect(writeOutBlock(twice, "first", () => undefined).reasons).toEqual([
    'the workflow template "feature" cannot be read here',
  ]);
});
