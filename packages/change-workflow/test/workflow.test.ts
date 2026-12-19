import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";

import {
  definitionOfWorkflow,
  parseChangeWorkflow,
  parseWorkflowDefinition,
  templateTurnedOff,
  parseWorkflowStepFile,
  questionsOf,
  serializeChangeWorkflow,
  serializeWorkflowDefinition,
  serializeWorkflowStepFile,
  type ChangeWorkflow,
  type WorkflowDefinition,
} from "../src/model.ts";
import { usesCorviSubagents, validateChangeWorkflow, validateDefinition } from "../src/validate.ts";
import {
  applyWorkflowOperation,
  arrivalOf,
  replaceWorkflow,
  startWorkflow,
  visitsOf,
  type OperationContext,
  type WorkflowOperation,
} from "../src/transitions.ts";
import { renderWorkflowOverview, renderWorkflowStep } from "../src/guide.ts";
import {
  checkTemplateText,
  findWorkflowFile,
  hidesSavedStep,
  matchesStepFile,
  mergeWorkflowFiles,
  resolveTemplate,
} from "../src/discovery.ts";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "../src/node/index.ts";
import type { WorkflowFileInput } from "../src/discovery.ts";

/** The one entry a reference names, or none. */
const findByKeyOrId = <T extends Parameters<typeof findWorkflowFile>[0][number]>(
  entries: readonly T[],
  reference: string,
): T | undefined => {
  const match = findWorkflowFile(entries, reference);
  return match.kind === "one" ? match.entry : undefined;
};

/** A folder's files of one extension, as the server reads a shipped folder. */
const readFolder = (dir: string, extension: string): WorkflowFileInput[] =>
  readdirSync(dir)
    .filter((name) => name.endsWith(extension))
    .sort()
    .map((name) => ({
      id: name.slice(0, -extension.length),
      source: "builtin" as const,
      text: readFileSync(join(dir, name), "utf8"),
    }));

const AT = "2026-12-02T10:00:00.000Z";
const agent: OperationContext = { by: "agent", at: AT };
const user: OperationContext = { by: "user", at: AT };

const FEATURE = `
label: Feature
instructions: Commit between steps.
start: plan
steps:
  - { id: plan, label: Plan, instructions: "Plan {id}." }
  - { id: implement, label: Implement }
  - { id: review, label: Review }
  - { id: human, label: Human review, kind: user, halt: true }
edges:
  - { from: plan, to: implement }
  - { from: implement, to: review }
  - { from: review, to: implement, outcome: changes-requested }
  - { from: review, to: human, outcome: approved }
  - { from: human, to: implement, outcome: changes-requested }
  - { from: human, outcome: approved }
`;

const definition = (text = FEATURE): WorkflowDefinition => {
  const parsed = parseWorkflowDefinition(text);
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  return parsed.success;
};

const started = (): ChangeWorkflow =>
  startWorkflow(definition(), { template: "feature", by: "user", at: AT });

const apply = (workflow: ChangeWorkflow, operation: WorkflowOperation, context = agent): ChangeWorkflow => {
  const result = applyWorkflowOperation(workflow, operation, context);
  if (Result.isFailure(result)) throw new Error(result.failure.message);
  return result.success;
};

const refusal = (workflow: ChangeWorkflow, operation: WorkflowOperation, context = agent): string => {
  const result = applyWorkflowOperation(workflow, operation, context);
  if (Result.isSuccess(result)) throw new Error("expected a refusal");
  return result.failure.message;
};

test("a template parses with defaults: agent steps, no halt, a column layout", () => {
  const parsed = definition();
  expect(parsed.start).toBe("plan");
  expect(parsed.steps[1]).toEqual({
    id: "implement",
    label: "Implement",
    kind: "agent",
    halt: false,
    instructions: "",
    position: { x: 0, y: 140 },
  });
  expect(parsed.edges.at(-1)).toEqual({ from: "human", outcome: "approved" });
  expect(validateDefinition(parsed)).toEqual({
    errors: [],
    warnings: [
      '"implement" is an agent step with no instructions',
      '"review" is an agent step with no instructions',
    ],
  });
});

test("a malformed template names every field it cannot read", () => {
  const parsed = parseWorkflowDefinition("steps:\n  - { id: 'a b', kind: robot }\nedges: nope\n");
  expect(Result.isFailure(parsed)).toBe(true);
  if (Result.isSuccess(parsed)) return;
  expect(parsed.failure.reasons).toEqual([
    'steps[0].id: "a b" is not a name Corvi can use (letters, digits, . _ -)',
    "steps[0].kind: agent or user",
    "edges: a list",
  ]);
  expect(Result.isFailure(parseWorkflowDefinition("- just a list"))).toBe(true);
  expect(Result.isFailure(parseWorkflowDefinition("{ unclosed"))).toBe(true);
});

test("the validator refuses what cannot be followed and warns about what nothing reaches or has no instructions", () => {
  const broken = definition(`
start: nowhere
steps: [{ id: a }, { id: b }, { id: c }]
edges:
  - { from: a, to: b }
  - { from: a, to: c }
  - { from: b, to: ghost }
`);
  expect(validateDefinition(broken).errors).toEqual([
    'start: "nowhere" is not a step: name one, or connect Start to it',
    'an edge from "b" goes to "ghost", which is not a step',
    '"a" has several ways out: the edge to "b" needs an outcome name',
    '"a" has several ways out: the edge to "c" needs an outcome name',
  ]);
  const unreachable = definition(`
steps: [{ id: a, instructions: Do a. }, { id: b, instructions: Do b. }]
edges: []
`);
  expect(validateDefinition(unreachable)).toEqual({
    errors: [],
    warnings: ['nothing leads to "b" from the start'],
  });
  // An agent step with nothing to follow is worth a look; a user step needs no instructions.
  const empty = definition(`
steps: [{ id: a }, { id: b, kind: user }]
edges: [{ from: a, to: b }]
`);
  expect(validateDefinition(empty)).toEqual({
    errors: [],
    warnings: ['"a" is an agent step with no instructions'],
  });
  const duplicate = definition(`
steps: [{ id: a }, { id: b }]
edges: [{ from: a, to: b, outcome: x }, { from: a, outcome: x }]
`);
  expect(validateDefinition(duplicate).errors).toEqual(['"a" has two "x" outcomes']);
});

test("a workflow moves along its edges, halts where a step says, and ends on an ending edge", () => {
  let workflow = started();
  expect(workflow.current).toBe("plan");
  expect(workflow.status).toBe("running");
  workflow = apply(workflow, { op: "done" });
  workflow = apply(workflow, { op: "done" });
  expect(workflow.current).toBe("review");
  expect(refusal(workflow, { op: "done" })).toBe('"Review" needs an outcome: changes-requested, approved');
  expect(refusal(workflow, { op: "done", outcome: "maybe" })).toBe(
    '"Review" has no outcome "maybe": changes-requested, approved',
  );
  workflow = apply(workflow, { op: "done", outcome: "changes-requested", note: "  add tests  " });
  expect(workflow.current).toBe("implement");
  expect(workflow.history.at(-1)).toEqual({
    event: "done",
    step: "review",
    to: "implement",
    outcome: "changes-requested",
    note: "add tests",
    by: "agent",
    at: AT,
  });
  workflow = apply(workflow, { op: "done" });
  workflow = apply(workflow, { op: "done", outcome: "approved" });
  expect(workflow.current).toBe("human");
  expect(workflow.status).toBe("waiting");
  expect(visitsOf(workflow, "implement")).toBe(2);
  expect(refusal(workflow, { op: "done", outcome: "approved" }, user)).toBe(
    '"Human review" is halted: wait for the user to say continue, then proceed',
  );
  workflow = apply(workflow, { op: "proceed" });
  expect(workflow.status).toBe("running");
  expect(refusal(workflow, { op: "done", outcome: "approved" })).toBe(
    '"Human review" is a user step: only the user can finish it',
  );
  workflow = apply(workflow, { op: "done", outcome: "approved" }, user);
  expect(workflow.status).toBe("finished");
  expect(refusal(workflow, { op: "done" }, user)).toBe("the workflow is finished");
});

test("a refusal names its reason, for a surface that acts on it", () => {
  const reason = (workflow: ChangeWorkflow, operation: WorkflowOperation, context = agent): string => {
    const result = applyWorkflowOperation(workflow, operation, context);
    if (Result.isSuccess(result)) throw new Error("expected a refusal");
    return result.failure.reason;
  };
  let workflow = started();
  // A note typed where the outcome goes: the step has one unnamed way out.
  expect(reason(workflow, { op: "done", outcome: "fixed it" })).toBe("no-outcomes");
  // Another step's outcome, given at the wrong step: not a note.
  expect(reason(workflow, { op: "done", outcome: "approved" })).toBe("unknown-outcome");
  expect(reason(workflow, { op: "done", outcome: "approved " })).toBe("unknown-outcome");
  // A last step has no way out to name.
  const last = { ...workflow, edges: workflow.edges.filter((edge) => edge.from !== workflow.current) };
  expect(reason(last, { op: "done", outcome: "fixed it" })).toBe("no-outcomes");
  expect(reason(workflow, { op: "proceed" })).toBe("not-halted");
  expect(reason(workflow, { op: "jump", step: "nope" })).toBe("unknown-step");
  expect(reason(workflow, { op: "remove", step: "plan" })).toBe("invalid");
  expect(reason({ ...workflow, active: false }, { op: "done" })).toBe("off");
  workflow = apply(apply(workflow, { op: "done" }), { op: "done" });
  expect(reason(workflow, { op: "done" })).toBe("needs-outcome");
  expect(reason(workflow, { op: "done", outcome: "maybe" })).toBe("unknown-outcome");
  workflow = apply(workflow, { op: "done", outcome: "approved" });
  expect(reason(workflow, { op: "done", outcome: "approved" }, user)).toBe("halted");
  workflow = apply(workflow, { op: "proceed" });
  expect(reason(workflow, { op: "done", outcome: "approved" })).toBe("user-step");
  // The last step: the user's review ends the workflow, and takes no further outcome.
  workflow = apply(workflow, { op: "done", outcome: "approved" }, user);
  expect(reason(workflow, { op: "done" }, user)).toBe("finished");
});

test("turning off the halt the workflow waits at releases it; a jump ignores halts", () => {
  let workflow = apply(started(), { op: "jump", step: "human" }, user);
  expect(workflow.status).toBe("running");
  workflow = apply(workflow, { op: "jump", step: "review" }, user);
  workflow = apply(workflow, { op: "done", outcome: "approved" });
  expect(workflow.status).toBe("waiting");
  workflow = apply(workflow, { op: "halt", step: "human", on: false }, user);
  expect(workflow.status).toBe("running");
  expect(workflow.history.at(-1)?.event).toBe("proceed");
  expect(workflow.steps.find((step) => step.id === "human")?.halt).toBe(false);
  expect(refusal(workflow, { op: "jump", step: "nope" })).toBe('no step "nope"');
});

test("adding a step after one splices it into that step's way out", () => {
  const stepTemplate = {
    id: "review",
    step: { label: "Second review", kind: "agent" as const, halt: true, instructions: "Look again." },
  };
  const workflow = apply(
    started(),
    { op: "add", template: "review", after: "plan" },
    { ...agent, stepTemplate },
  );
  const added = workflow.steps.find((step) => step.id === "review-2");
  expect(added).toMatchObject({ label: "Second review", halt: true, instructions: "Look again." });
  expect(workflow.edges.filter((edge) => edge.from === "plan" || edge.from === "review-2")).toEqual([
    { from: "plan", to: "review-2" },
    { from: "review-2", to: "implement" },
  ]);
  expect(
    refusal(started(), { op: "add", template: "review", after: "review" }, { ...agent, stepTemplate }),
  ).toBe('"Review" has several ways out: add the step without "after" and connect it');
});

test("removing a step reconnects its ways in to its one way out, never the current step", () => {
  let workflow = started();
  expect(refusal(workflow, { op: "remove", step: "plan" })).toBe(
    '"Plan" is the current step: jump elsewhere first',
  );
  workflow = apply(workflow, { op: "remove", step: "implement" });
  expect(workflow.edges).toContainEqual({ from: "plan", to: "review" });
  expect(workflow.steps.map((step) => step.id)).toEqual(["plan", "review", "human"]);
  // Review's loop back to implement went with it; human's way back reconnects to review.
  expect(workflow.edges).toContainEqual({ from: "human", to: "review", outcome: "changes-requested" });
});

test("removing the start moves it to the step it led to, or to the first one left", () => {
  const workflow = apply(started(), { op: "jump", step: "review" }, user);
  const removed = apply(workflow, { op: "remove", step: "plan" });
  expect(removed.start).toBe("implement");
  expect(removed.current).toBe("review");
  // The step it led to, also when that is not the first one left; which it is when it led nowhere.
  const loose = apply(workflow, { op: "disconnect", from: "plan", to: "implement" });
  const skipping = apply(loose, { op: "connect", from: "plan", to: "human" });
  expect(apply(skipping, { op: "remove", step: "plan" }).start).toBe("human");
  expect(apply(loose, { op: "remove", step: "plan" }).start).toBe("implement");
  // Another step's removal leaves it.
  expect(apply(workflow, { op: "remove", step: "implement" }).start).toBe("plan");
});

test("connecting refuses an edge the validator would refuse", () => {
  const workflow = started();
  expect(refusal(workflow, { op: "connect", from: "plan", to: "review" })).toBe(
    '"plan" has several ways out: the edge to "implement" needs an outcome name; "plan" has several ways out: the edge to "review" needs an outcome name',
  );
  const ended = apply(workflow, { op: "disconnect", from: "human", outcome: "approved" });
  expect(ended.edges.some((edge) => edge.from === "human" && edge.to === undefined)).toBe(false);
  const reconnected = apply(ended, { op: "connect", from: "human", outcome: "approved" });
  expect(reconnected.edges.at(-1)).toEqual({ from: "human", outcome: "approved" });
});

test("a change's workflow round-trips through its file", () => {
  const workflow = apply(apply(started(), { op: "done", note: "line one\nline two" }), {
    op: "instructions",
    text: "Commit.\nPush.",
  });
  const text = serializeChangeWorkflow(workflow);
  const parsed = parseChangeWorkflow(text);
  expect(Result.isSuccess(parsed)).toBe(true);
  if (Result.isFailure(parsed)) return;
  expect(parsed.success).toEqual(workflow);
  expect(validateChangeWorkflow(parsed.success).errors).toEqual([]);
});

test("the guide tells the agent where it is, what to do, and how to leave", () => {
  let workflow = apply(started(), { op: "done" });
  workflow = apply(workflow, { op: "done" });
  workflow = apply(workflow, { op: "done", outcome: "changes-requested", note: "missing tests" });
  const fill = (text: string): string => text.replaceAll("{id}", "my-change");
  const step = renderWorkflowStep(workflow, fill);
  expect(step).toContain('Current step: "Implement" (implement, agent step)');
  expect(step).toContain('Arrived from "Review" via changes-requested: missing tests');
  expect(step).toContain("→ Review (review)");
  expect(step).toContain("Workflow instructions (for every step): `workflow show`.");
  const overview = renderWorkflowOverview(workflow, fill);
  expect(overview).toContain("Commit between steps.");
  expect(overview).toContain('> implement: "Implement" (agent step) — done 1×');
  expect(overview).toContain("approved → (end of the workflow)");
  // `done` and `proceed` already answer with the step they lead to: nothing says to read it again.
  expect(overview).toContain("`workflow done` and `workflow proceed` answer with the step they lead to");
  expect(overview).not.toContain("each time you arrive");
  expect(renderWorkflowStep(started(), fill)).toContain("Plan my-change.");
  const waiting = apply(
    apply(apply(started(), { op: "jump", step: "review" }, user), { op: "done", outcome: "approved" }),
    {
      op: "halt",
      step: "plan",
      on: true,
    },
  );
  const halted = renderWorkflowStep(waiting, fill);
  expect(halted).toContain("HALTED");
  expect(halted).toContain("call `workflow proceed`: it answers with this step's instructions.");
  expect(halted).not.toContain("`workflow step`");
});

test("workflow step files parse with defaults and refuse a missing label", () => {
  const parsed = parseWorkflowStepFile("---\nlabel: Review\n---\nLook.\n");
  expect(parsed).toEqual(
    Result.succeed({ label: "Review", kind: "agent", halt: false, instructions: "Look." }),
  );
  const refused = parseWorkflowStepFile("---\nkind: user\n---\n");
  expect(Result.isFailure(refused)).toBe(true);

  // A phase is optional, and one of the working phases: finishing a change is not a step's.
  expect(parseWorkflowStepFile("---\nlabel: Build\nphase: Implementation\n---\n")).toEqual(
    Result.succeed({ label: "Build", kind: "agent", halt: false, phase: "Implementation", instructions: "" }),
  );
  // `enabled: false` turns a step off; only a boolean is accepted.
  expect(parseWorkflowStepFile("---\nlabel: Old\nenabled: false\n---\n")).toEqual(
    Result.succeed({ label: "Old", kind: "agent", halt: false, enabled: false, instructions: "" }),
  );
  expect(parseWorkflowStepFile("---\nlabel: Old\nenabled: true\n---\n")).toEqual(
    Result.succeed({ label: "Old", kind: "agent", halt: false, instructions: "" }),
  );
  const notBoolean = parseWorkflowStepFile("---\nlabel: Old\nenabled: soon\n---\n");
  expect(Result.isFailure(notBoolean) && notBoolean.failure.reasons).toEqual(["enabled: a boolean"]);
  const completed = parseWorkflowStepFile("---\nlabel: Ship\nphase: Completed\n---\n");
  expect(Result.isFailure(completed) && completed.failure.reasons).toEqual([
    "phase: Ideation, Implementation, Verification, Blocked or none",
  ]);
});

test("a workflow step turned off still shadows its id, and says it is off", () => {
  const discovery = mergeWorkflowFiles({
    templates: [],
    steps: [
      { id: "review", source: "builtin", text: "---\nlabel: Review\n---\nLook." },
      {
        id: "review",
        source: "workspace",
        origin: "personal",
        text: "---\nlabel: Mine\nenabled: false\n---\n",
      },
    ],
  });
  expect(discovery.steps.map((one) => [one.key, one.step.enabled])).toEqual([["workspace:review", false]]);
});

test("discovery lets a more specific scope shadow a template and skips broken files", () => {
  const discovery = mergeWorkflowFiles({
    templates: [
      { id: "feature", source: "builtin", text: FEATURE },
      { id: "feature", source: "workspace", text: "label: Mine\nsteps: [{ id: only }]\n" },
      { id: "broken", source: "workspace", text: "steps: [{ id: a }]\nstart: b\n" },
    ],
    steps: [{ id: "review", source: "builtin", text: "---\nlabel: Review\n---\nLook." }],
  });
  expect(discovery.templates.map((one) => [one.key, one.definition.label])).toEqual([
    ["workspace:feature", "Mine"],
  ]);
  expect(discovery.skipped).toMatchObject([
    {
      key: "workspace:broken",
      reasons: ['start: "b" is not a step: name one, or connect Start to it'],
    },
  ]);
  expect(findByKeyOrId(discovery.steps, "review")?.key).toBe("builtin:review");
  expect(findByKeyOrId(discovery.steps, "builtin:review")?.id).toBe("review");
  // A `builtin:` key pins the shipped file, even when a workspace's file of that id shadows it.
  const shadowed = mergeWorkflowFiles({
    templates: [
      { id: "feature", source: "builtin", text: FEATURE },
      { id: "feature", source: "workspace", origin: "ws", text: FEATURE },
    ],
    steps: [],
  });
  expect(findByKeyOrId(shadowed.allTemplates, "builtin:feature")?.key).toBe("builtin:feature");
});

test("the shipped templates and steps all parse and validate", async () => {
  // Read where they ship, as the server reads them.
  const discovery = mergeWorkflowFiles({
    templates: readFolder(builtinWorkflowTemplatesDir(), ".workflow.yaml"),
    steps: readFolder(builtinWorkflowStepsDir(), ".step.md"),
  });
  expect(discovery.skipped).toEqual([]);
  expect(discovery.templates.map((one) => one.id)).toEqual(["feature"]);
  expect(discovery.steps.map((one) => one.id).sort()).toEqual([
    "agent-review",
    "commit-pr-checks",
    "human-review",
    "implement",
    "new",
    "plan",
  ]);
  const feature = discovery.templates[0]!.definition;
  expect(feature.steps.map((step) => step.label)).toEqual(["Plan", "Implement", "Agent review"]);
  // The shipped template points to the shipped steps rather than copying them.
  expect(feature.steps.map((step) => step.step)).toEqual(["plan", "implement", "agent-review"]);
  expect(feature.steps.map((step) => step.phase)).toEqual(["Ideation", "Implementation", "Verification"]);
  expect(feature.steps.every((step) => step.instructions !== "")).toBe(true);
  expect(feature.steps.every((step) => !step.halt)).toBe(true);
  expect(validateDefinition(feature)).toEqual({ errors: [], warnings: [] });
});

const REFERENCING = `label: Referencing
steps:
  - { id: first, step: plan, position: { x: 5, y: 6 } }
  - id: second
    label: Inline
    instructions: Do it here.
edges:
  - { from: first, to: second }
`;
const PLAN_STEP = "---\nlabel: Plan\nkind: agent\nphase: Ideation\n---\nPlan it.\n";

test("a template step that points to a workflow step parses as a reference and writes back as one", () => {
  const parsed = parseWorkflowDefinition(REFERENCING, "referencing");
  if (!Result.isSuccess(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success.steps[0]).toMatchObject({ id: "first", step: "plan", position: { x: 5, y: 6 } });
  expect(parsed.success.steps[1]?.step).toBeUndefined();
  // Resolved, the content is the step file's; written back, it is only the reference again.
  const plan = parseWorkflowStepFile(PLAN_STEP);
  if (!Result.isSuccess(plan)) throw new Error("plan");
  const resolved = resolveTemplate(parsed.success, (id) => (id === "plan" ? plan.success : undefined));
  expect(resolved.reasons).toEqual([]);
  expect(resolved.value.steps[0]).toEqual({
    id: "first",
    step: "plan",
    label: "Plan",
    kind: "agent",
    halt: false,
    phase: "Ideation",
    instructions: "Plan it.",
    position: { x: 5, y: 6 },
  });
  const text = serializeWorkflowDefinition(resolved.value);
  expect(text).toContain("  - id: first\n    step: plan\n    position:");
  expect(text).not.toContain("Plan it.");
  expect(text).toContain("Do it here.");
  const again = parseWorkflowDefinition(text, "referencing");
  expect(Result.isSuccess(again) && again.success.steps).toEqual(parsed.success.steps);
});

test("a reference that names no step file is a reason, and the rest of the template still resolves", () => {
  const parsed = parseWorkflowDefinition(
    "steps:\n  - { id: a, step: plan }\n  - { id: b, step: gone }\nedges: [{ from: a, to: b }]\n",
  );
  if (!Result.isSuccess(parsed)) throw new Error("parse");
  const plan = parseWorkflowStepFile(PLAN_STEP);
  if (!Result.isSuccess(plan)) throw new Error("plan");
  const resolved = resolveTemplate(parsed.success, (id) => (id === "plan" ? plan.success : undefined));
  expect(resolved.reasons).toEqual(['steps[1].step: no workflow step "gone"']);
  expect(resolved.value.steps.map((step) => [step.id, step.label, step.step])).toEqual([
    ["a", "Plan", "plan"],
    ["b", "gone", "gone"],
  ]);
});

test("only a more specific step file hides one saved for a template to point to", () => {
  // A workspace template saving to its workspace over a built-in: the new file wins.
  expect(hidesSavedStep("builtin", "workspace")).toBe(false);
  // The same place: what the overwrite question is for.
  expect(hidesSavedStep("workspace", "workspace")).toBe(false);
  // Saving into a workspace under a checkout's file the template reads: it would keep reading that one.
  expect(hidesSavedStep("repository", "workspace")).toBe(true);
});

test("a reference takes nothing but its id and position from the template", () => {
  const parsed = parseWorkflowDefinition(
    "steps:\n  - { id: a, step: plan, label: Mine, instructions: Other }\n  - { id: b, step: 'a//b' }\n  - { id: c, step: 'builtin:plan' }\n  - { id: d, step: 'other:plan' }\n",
  );
  expect(Result.isFailure(parsed) && parsed.failure.reasons).toEqual([
    'steps[0].label: not allowed with step (it comes from the workflow step "plan")',
    'steps[0].instructions: not allowed with step (it comes from the workflow step "plan")',
    'steps[1].step: "a//b" does not name a file (a name, a path of names, or a key)',
    // A key or a path names a file as well as a bare name does; an unknown prefix does not.
    'steps[3].step: "other:plan" does not name a file (a name, a path of names, or a key)',
  ]);
});

test("discovery resolves a template's references and skips one that names no step file", () => {
  const discovery = mergeWorkflowFiles({
    templates: [
      { id: "referencing", source: "builtin", text: REFERENCING },
      { id: "dangling", source: "builtin", text: "steps: [{ id: a, step: gone }]\n" },
    ],
    steps: [
      { id: "plan", source: "builtin", text: PLAN_STEP },
      // The more specific scope's file is the one a reference reads, turned off or not.
      {
        id: "plan",
        source: "workspace",
        origin: "ws",
        text: "---\nlabel: Plan here\nenabled: false\n---\nPlan it here.\n",
      },
    ],
  });
  expect(discovery.templates.map((one) => one.definition.steps[0]?.label)).toEqual(["Plan here"]);
  expect(discovery.skipped).toMatchObject([
    // The reason is also marked as a reference naming nothing, for a caller that checks those itself.
    {
      key: "builtin:dangling",
      reasons: ['steps[0].step: no workflow step "gone"'],
      unresolved: ['steps[0].step: no workflow step "gone"'],
    },
  ]);
  // A checkout's template reads its own checkout's step file before another checkout's.
  const repositories = mergeWorkflowFiles({
    templates: [{ id: "referencing", source: "repository", origin: "two", text: REFERENCING }],
    steps: [
      { id: "plan", source: "repository", origin: "one", text: "---\nlabel: One\n---\n" },
      { id: "plan", source: "repository", origin: "two", text: "---\nlabel: Two\n---\n" },
    ],
  });
  expect(repositories.templates[0]?.definition.steps[0]?.label).toBe("Two");
  // …and never another checkout's: without its own it reads the workspace's, then the built-in.
  const elsewhere = mergeWorkflowFiles({
    templates: [{ id: "referencing", source: "repository", origin: "three", text: REFERENCING }],
    steps: [
      { id: "plan", source: "builtin", text: "---\nlabel: Built-in\n---\n" },
      { id: "plan", source: "repository", origin: "one", text: "---\nlabel: One\n---\n" },
    ],
  });
  expect(elsewhere.templates[0]?.definition.steps[0]?.label).toBe("Built-in");
  // A built-in template reads the most specific file the change has.
  const specific = mergeWorkflowFiles({
    templates: [{ id: "referencing", source: "builtin", text: REFERENCING }],
    steps: [
      { id: "plan", source: "builtin", text: "---\nlabel: Built-in\n---\n" },
      { id: "plan", source: "repository", origin: "one", text: "---\nlabel: One\n---\n" },
    ],
  });
  expect(specific.templates[0]?.definition.steps[0]?.label).toBe("One");
  // A file's own check is its structure only: which step files a change sees is discovery's.
  expect(checkTemplateText("steps: [{ id: a, step: gone }]\n", "dangling")).toMatchObject({
    value: { steps: [{ id: "a", step: "gone" }] },
  });
});

test("a template's warnings are given once its references are resolved, and not before", () => {
  // One step points to a step file, one is written out in full with nothing for its agent to follow.
  const text = "steps: [{ id: a, step: plan }, { id: b, label: Empty }]\nedges: [{ from: a, to: b }]\n";
  const written = { label: "Plan", kind: "agent" as const, halt: false, instructions: "Plan it." };
  const empty = { ...written, instructions: "" };
  const warningsOf = (checked: ReturnType<typeof checkTemplateText>): readonly string[] => {
    if (!("value" in checked)) throw new Error(checked.reasons.join("; "));
    return checked.warnings;
  };
  // Unresolved, the reference reads as an agent step with no instructions too: nothing is said.
  expect(warningsOf(checkTemplateText(text, "mixed"))).toEqual([]);
  // Resolved, only the step that really has none is named.
  expect(warningsOf(checkTemplateText(text, "mixed", () => written))).toEqual([
    '"b" is an agent step with no instructions',
  ]);
  // A step file with no instructions is named through the template that points to it.
  expect(warningsOf(checkTemplateText(text, "mixed", () => empty))).toEqual([
    '"a" is an agent step with no instructions',
    '"b" is an agent step with no instructions',
  ]);
  // A reference that names no file is a reason, with no warnings beside it.
  expect(checkTemplateText(text, "mixed", () => undefined)).toEqual({
    reasons: ['steps[0].step: no workflow step "plan"'],
    unresolved: ['steps[0].step: no workflow step "plan"'],
  });
});

test("a workflow copied from a template remembers each step file, and save-as can tell an edited one", () => {
  const discovery = mergeWorkflowFiles({
    templates: [{ id: "referencing", source: "builtin", text: REFERENCING }],
    steps: [{ id: "plan", source: "builtin", text: PLAN_STEP }],
  });
  const workflow = startWorkflow(discovery.templates[0]!.definition, { by: "user", at: AT });
  // The change's own file is the whole copy, with where it came from.
  const text = serializeChangeWorkflow(workflow);
  expect(text).toContain("  - id: first\n    step: plan\n    label: Plan\n");
  expect(text).toContain("Plan it.");
  const reread = parseChangeWorkflow(text);
  expect(Result.isSuccess(reread) && reread.success.steps[0]?.step).toBe("plan");
  const file = discovery.steps[0]!.step;
  const first = workflow.steps[0]!;
  expect(matchesStepFile(workflow, first, file)).toBe(true);
  expect(matchesStepFile(workflow, { ...first, instructions: "Plan it differently." }, file)).toBe(false);
  expect(matchesStepFile(workflow, { ...first, phase: "Verification" }, file)).toBe(false);
  // A step added from the toolbox remembers its step file too.
  const added = applyWorkflowOperation(
    workflow,
    { op: "add", template: "plan" },
    { ...user, stepTemplate: { id: "plan", step: file } },
  );
  expect(Result.isSuccess(added) && added.success.steps.at(-1)).toEqual({
    id: "plan",
    step: "plan",
    label: "Plan",
    kind: "agent",
    halt: false,
    phase: "Ideation",
    instructions: "Plan it.",
    position: { x: 0, y: 280 },
  });
  // A step file whose name is not a step id is remembered all the same: any name a file can have is
  // one a reference can name.
  const oddly = applyWorkflowOperation(
    workflow,
    { op: "add", template: "Code review" },
    { ...user, stepTemplate: { id: "Code review", step: file } },
  );
  if (!Result.isSuccess(oddly)) throw new Error(oddly.failure.message);
  expect(oddly.success.steps.at(-1)?.step).toBe("Code review");
  expect(Result.isSuccess(parseChangeWorkflow(serializeChangeWorkflow(oddly.success)))).toBe(true);
  // A step file in a folder of the user's is remembered by its path.
  const nested = applyWorkflowOperation(
    workflow,
    { op: "add", template: "workflow-steps/plan" },
    { ...user, stepTemplate: { id: "workflow-steps/plan", step: file } },
  );
  if (!Result.isSuccess(nested)) throw new Error(nested.failure.message);
  expect(nested.success.steps.at(-1)?.step).toBe("workflow-steps/plan");
  // A change's workflow holds whole steps: a template's bare reference is refused there.
  const bare = parseChangeWorkflow("steps: [{ id: plan, step: plan }]\n");
  expect(Result.isFailure(bare) && bare.failure.reasons).toEqual([
    `steps[0]: a change's workflow holds the whole step (label, instructions): "step: plan" alone is a template's reference`,
  ]);
});

test("the note that brought a halted step survives the user's continue", () => {
  let workflow = apply(started(), { op: "done" });
  workflow = apply(workflow, { op: "done" });
  workflow = apply(workflow, { op: "done", outcome: "approved", note: "looks good" });
  expect(workflow.status).toBe("waiting");
  workflow = apply(workflow, { op: "proceed" }, user);
  expect(arrivalOf(workflow)?.note).toBe("looks good");
  expect(renderWorkflowStep(workflow, (text) => text)).toContain("looks good");
});

test("a whole-file replace keeps the history and status, and the pointer when its step remains", () => {
  const before = apply(started(), { op: "done", note: "planned" });
  const edited: ChangeWorkflow = {
    ...before,
    label: "Relabelled",
    history: [],
    current: "plan",
    status: "finished",
  };
  const replaced = replaceWorkflow(before, edited);
  if (Result.isFailure(replaced)) throw new Error(replaced.failure.message);
  expect(replaced.success.label).toBe("Relabelled");
  expect(replaced.success.history).toEqual(before.history);
  expect(replaced.success.current).toBe("implement");
  expect(replaced.success.status).toBe("running");

  // The current step renamed away: the file's own pointer stands.
  const renamed: ChangeWorkflow = {
    ...before,
    current: "build",
    steps: before.steps.map((step) => (step.id === "implement" ? { ...step, id: "build" } : step)),
    edges: before.edges.map((edge) => ({
      ...edge,
      ...(edge.from === "implement" ? { from: "build" } : {}),
      ...(edge.to === "implement" ? { to: "build" } : {}),
    })),
  };
  const moved = replaceWorkflow(before, renamed);
  if (Result.isFailure(moved)) throw new Error(moved.failure.message);
  expect(moved.success.current).toBe("build");

  // The current step removed, the pointer sent to a step that was there: a move, refused.
  const removed: ChangeWorkflow = {
    ...before,
    current: "review",
    steps: before.steps.filter((step) => step.id !== "implement"),
    edges: before.edges
      .filter((edge) => edge.from !== "implement")
      .map((edge) => (edge.to === "implement" ? { ...edge, to: "review" } : edge)),
  };
  const refused = replaceWorkflow(before, removed);
  expect(Result.isFailure(refused) && refused.failure.message).toContain("cannot be removed");
});

test("disconnecting with no target or outcome removes the step's unnamed ending edge", () => {
  const ending = definition(`
label: Ends
start: a
steps:
  - { id: a, label: A }
  - { id: b, label: B }
edges:
  - { from: a, to: b }
  - { from: b }
`);
  const cut = apply(startWorkflow(ending, { by: "user", at: AT }), { op: "disconnect", from: "b" });
  expect(cut.edges).toEqual([{ from: "a", to: "b" }]);
  // Nothing unnamed ends at "a": its edge is named by its target.
  expect(Result.isFailure(applyWorkflowOperation(cut, { op: "disconnect", from: "a" }, agent))).toBe(true);
});

test("a workflow turned off keeps its place, refuses to move forward, and picks up where it was", () => {
  const halted = apply(apply(apply(started(), { op: "done" }), { op: "done" }), {
    op: "done",
    outcome: "approved",
  });
  expect(halted.status).toBe("waiting");
  const off = apply(halted, { op: "active", on: false }, user);
  expect(off).toMatchObject({ active: false, current: "human", status: "waiting" });
  expect(off.history).toEqual(halted.history);
  expect(refusal(off, { op: "proceed" }, user)).toContain("off");
  // Editing and a hand on the pointer still work while it is off.
  const moved = apply(
    apply(off, { op: "halt", step: "review", on: true }, user),
    { op: "jump", step: "plan" },
    user,
  );
  expect(moved).toMatchObject({ active: false, current: "plan", status: "running" });
  expect(refusal(moved, { op: "done" })).toContain("off");
  // A whole-file replace keeps it off; the file says so, and reads back the same.
  const replaced = replaceWorkflow(moved, { ...moved, active: true });
  expect(Result.isSuccess(replaced) && replaced.success.active).toBe(false);
  const text = serializeChangeWorkflow(moved);
  expect(text).toContain("active: false");
  const read = parseChangeWorkflow(text);
  expect(Result.isSuccess(read) && read.success.active).toBe(false);
  expect(serializeChangeWorkflow(apply(moved, { op: "active", on: true }))).not.toContain("active:");
  // The agent is told first that the workflow is off, and is not given the step's instructions.
  const fill = (text: string): string => text;
  expect(renderWorkflowOverview(moved, fill)).toStartWith("THIS WORKFLOW IS OFF");
  const step = renderWorkflowStep(moved, fill);
  expect(step).toStartWith("THIS WORKFLOW IS OFF");
  expect(step).not.toContain("Plan {id}.");
});

test("a file without `active` is on, and a malformed one is named", () => {
  const read = parseChangeWorkflow(serializeChangeWorkflow(started()));
  expect(Result.isSuccess(read) && read.success.active).toBe(true);
  const bad = parseChangeWorkflow(`${serializeChangeWorkflow(started())}active: sometimes\n`);
  expect(Result.isFailure(bad) && bad.failure.reasons).toContain("active: true or false");
});

test("a step saved to the catalogue reads back as the same workflow step", () => {
  const step = {
    label: "Review: deep",
    kind: "user",
    halt: true,
    phase: "Verification",
    enabled: false,
    instructions: "Look hard.\n\nThen decide.",
  } as const;
  const read = parseWorkflowStepFile(serializeWorkflowStepFile(step));
  expect(Result.isSuccess(read) && read.success).toEqual(step);
  const empty = parseWorkflowStepFile(
    serializeWorkflowStepFile({ label: "New", kind: "agent", halt: false, instructions: "" }),
  );
  expect(Result.isSuccess(empty) && empty.success).toEqual({
    label: "New",
    kind: "agent",
    halt: false,
    instructions: "",
  });
});

test("a workflow says where its agent's questions go, and nothing is the harness's own way", () => {
  const text = (questions: string): string =>
    `label: Feature\n${questions}start: plan\nsteps:\n  - id: plan\n    label: Plan\nedges:\n  - from: plan\n`;
  const parsed = (questions: string): WorkflowDefinition =>
    Result.getOrThrow(parseWorkflowDefinition(text(questions)));
  expect(parsed("").questions).toBeUndefined();
  expect(questionsOf(parsed(""))).toBe("harness");
  // `harness` is the default, so it is not kept: a file never grows a line that says nothing.
  expect(parsed("questions: harness\n").questions).toBeUndefined();
  expect(parsed("questions: corvi\n").questions).toBe("corvi");
  expect(questionsOf(parsed("questions: corvi\n"))).toBe("corvi");
  expect(Result.getOrThrow(Result.flip(parseWorkflowDefinition(text("questions: slack\n")))).reasons).toEqual(
    ["questions: corvi or harness"],
  );

  // It survives the round trip through a template and through a change's own workflow.
  const template = serializeWorkflowDefinition(parsed("questions: corvi\n"));
  expect(template).toContain("questions: corvi");
  expect(serializeWorkflowDefinition(parsed(""))).not.toContain("questions");
  const workflow = startWorkflow(Result.getOrThrow(parseWorkflowDefinition(template)), {
    by: "user",
    at: AT,
  });
  const copy = Result.getOrThrow(parseChangeWorkflow(serializeChangeWorkflow(workflow)));
  expect(copy.questions).toBe("corvi");
  // Saving a change's workflow as a template keeps it too.
  expect(definitionOfWorkflow(copy).questions).toBe("corvi");
});

test("the overview tells the agent to ask through the inbox only when questions go through Corvi", () => {
  const text = (questions: string): string =>
    `label: Feature\n${questions}start: plan\nsteps:\n  - id: plan\n    label: Plan\nedges:\n  - from: plan\n`;
  const overview = (questions: string): string =>
    renderWorkflowOverview(
      startWorkflow(Result.getOrThrow(parseWorkflowDefinition(text(questions))), { by: "user", at: AT }),
      (line) => line,
    );
  expect(overview("questions: corvi\n")).toContain("Ask the user through Corvi's inbox (`inbox ask`");
  expect(overview("questions: corvi\n")).toContain("nobody is watching it");
  expect(overview("")).not.toContain("inbox");
});

const delegating = (subagents: string, instructions = "Plan it."): string =>
  `label: Feature\n${subagents}start: plan\nsteps:\n  - id: plan\n    label: Plan\n    instructions: ${JSON.stringify(instructions)}\nedges:\n  - from: plan\n`;

test("a workflow says where its agent delegates, and nothing leaves it both ways", () => {
  const parsed = (subagents: string): WorkflowDefinition =>
    Result.getOrThrow(parseWorkflowDefinition(delegating(subagents)));
  expect(parsed("").subagents).toBeUndefined();
  expect(serializeWorkflowDefinition(parsed(""))).not.toContain("subagents");
  // Nothing is not `harness`, so every value is kept: through a template, a change's own workflow,
  // and a template saved from it.
  for (const value of ["corvi", "harness", "none"] as const) {
    const template = serializeWorkflowDefinition(parsed(`subagents: ${value}\n`));
    expect(template).toContain(`subagents: ${value}\n`);
    const workflow = startWorkflow(Result.getOrThrow(parseWorkflowDefinition(template)), {
      by: "user",
      at: AT,
    });
    const copy = Result.getOrThrow(parseChangeWorkflow(serializeChangeWorkflow(workflow)));
    expect(copy.subagents).toBe(value);
    expect(definitionOfWorkflow(copy).subagents).toBe(value);
  }
  expect(
    Result.getOrThrow(Result.flip(parseWorkflowDefinition(delegating("subagents: pi\n")))).reasons,
  ).toEqual(["subagents: corvi, harness or none"]);
});

test("the agent is told where to delegate, and what a step naming Corvi's subagents means then", () => {
  const CREATE = "Have a subagent review it: `corvi subagent create <key>`.";
  const started = (subagents: string, instructions?: string): ChangeWorkflow =>
    startWorkflow(Result.getOrThrow(parseWorkflowDefinition(delegating(subagents, instructions))), {
      by: "user",
      at: AT,
    });
  const overview = (subagents: string): string => renderWorkflowOverview(started(subagents), (line) => line);
  expect(overview("")).not.toContain("subagent");
  expect(overview("subagents: corvi\n")).toContain("Delegate work to Corvi's subagents");
  expect(overview("subagents: harness\n")).toContain("your harness's own subagents, not to Corvi's");
  // A window opened under `corvi` or `none` has none of its own.
  expect(overview("subagents: harness\n")).toContain("use `corvi subagent` in a shell instead");
  expect(overview("subagents: none\n")).toContain("Do not delegate work to subagents");

  const step = (subagents: string, instructions?: string): string =>
    renderWorkflowStep(started(subagents, instructions), (line) => line);
  const own = step("subagents: harness\n", CREATE);
  expect(own).toContain("give the same task to one of your harness's own");
  // Before the instructions it is about.
  expect(own.indexOf("give the same task")).toBeLessThan(own.indexOf("corvi subagent create"));
  expect(step("subagents: none\n", CREATE)).toContain("do that part\nyourself");
  for (const quiet of [step("", CREATE), step("subagents: corvi\n", CREATE), step("subagents: none\n")]) {
    expect(quiet).not.toContain("This workflow");
  }
});

test("a step that delegates to a Corvi subagent is a warning only where there are none", () => {
  const warnings = (subagents: string, instructions: string): readonly string[] =>
    validateDefinition(Result.getOrThrow(parseWorkflowDefinition(delegating(subagents, instructions))))
      .warnings;
  const CREATE = "Run `corvi subagent create`.";
  expect(warnings("subagents: none\n", CREATE)).toEqual([
    '"plan" delegates to a Corvi subagent, but the workflow says subagents: none: the agent does that part itself',
  ]);
  expect(warnings("subagents: none\n", "Await it with Corvi's `subagent` tool.")).toHaveLength(1);
  expect(warnings("subagents: none\n", "Plan it.")).toEqual([]);
  for (const subagents of ["", "subagents: corvi\n", "subagents: harness\n"]) {
    expect(warnings(subagents, CREATE)).toEqual([]);
  }
});

test("the shipped review step is one that delegates to a Corvi subagent", async () => {
  const text = await Bun.file(join(builtinWorkflowStepsDir(), "agent-review.step.md")).text();
  expect(usesCorviSubagents(Result.getOrThrow(parseWorkflowStepFile(text)))).toBe(true);
});

test("the shipped review step has the reviewer told not to stash, nor to repeat the whole suite", async () => {
  const text = await Bun.file(join(builtinWorkflowStepsDir(), "agent-review.step.md")).text();
  expect(text).toContain("never to run `git stash`");
  expect(text).toContain("not the whole suite again");
});

test("the shipped review step asks for calibrated ratings, and nits alone do not send the work back", async () => {
  const text = await Bun.file(join(builtinWorkflowStepsDir(), "agent-review.step.md")).text();
  expect(text).toContain("`must-fix` only for a real bug in normal use");
  expect(text).toContain("`nit` for everything else");
  expect(text).toContain("nits alone do not send the work");
});

test("a template is turned off by `enabled: false` at its top, and still shadows its identity", () => {
  const off = `enabled: false\n${FEATURE}`;
  expect(templateTurnedOff(off)).toBe(true);
  expect(templateTurnedOff(FEATURE)).toBe(false);
  expect(templateTurnedOff("enabled: no\n")).toBe(false);
  const discovery = mergeWorkflowFiles({
    templates: [
      { id: "feature", source: "builtin", text: FEATURE },
      { id: "feature", source: "workspace", origin: "personal", text: off },
    ],
    steps: [],
  });
  expect(discovery.templates.map((one) => [one.key, one.enabled])).toEqual([["workspace:feature", false]]);
});

test("the step says which worktree setup still runs or failed, and nothing when there is none", () => {
  const fill = (text: string): string => text;
  const quiet = renderWorkflowStep(started(), fill);
  expect(quiet).not.toContain("worktrees");
  expect(renderWorkflowStep(started(), fill, [])).toBe(quiet);

  const running = renderWorkflowStep(started(), fill, [
    { label: "Set up the checkout", window: "w-1", state: { _tag: "Running" } },
  ]);
  expect(running).toContain('"Set up the checkout" is running in window w-1');
  expect(running).not.toContain("did not succeed");
  // Read before the step's own instructions, which it bears on.
  expect(running.indexOf("w-1")).toBeLessThan(running.indexOf("Instructions:"));

  const failed = renderWorkflowStep(started(), fill, [
    { label: "Install", window: "w-2", state: { _tag: "Failed", exitCode: 3 } },
    { label: "Build", window: "w-3", state: { _tag: "Failed" } },
  ]);
  expect(failed).toContain('"Install" failed with exit code 3 (window w-2)');
  expect(failed).toContain('"Build" was stopped');
  // Its window went with it: nothing to look at.
  expect(failed).not.toContain("w-3");
  expect(failed).not.toContain("still being set up");
});
