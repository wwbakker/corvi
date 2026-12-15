/** A step's outcomes: the results it lists, and the edges that say where each one leads. */
import { expect, test } from "bun:test";
import { Result } from "effect";

import { endingsOf } from "../src/blocks.ts";
import { matchesStepFile, mergeWorkflowFiles, type WorkflowDiscovery } from "../src/discovery.ts";
import { renderWorkflowStep } from "../src/guide.ts";
import {
  parseChangeWorkflow,
  parseWorkflowDefinition,
  parseWorkflowStepFile,
  serializeChangeWorkflow,
  serializeWorkflowStepFile,
  type ChangeWorkflow,
} from "../src/model.ts";
import { applyWorkflowOperation, type WorkflowOperation, type WorkflowRefusal } from "../src/transitions.ts";
import { validateChangeWorkflow } from "../src/validate.ts";

const AT = "2026-12-09T10:00:00.000Z";
const REVIEW = "{ id: review, label: Review, instructions: x, outcomes: [approved, rejected, unclear] }";

const workflowWith = (edges: string, review = REVIEW): ChangeWorkflow => {
  const parsed = parseChangeWorkflow(
    `steps: [${review}, { id: ship, label: Ship, instructions: x }]\nedges: ${edges}\n`,
  );
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  return parsed.success;
};
const run = (
  workflow: ChangeWorkflow,
  operation: WorkflowOperation,
): Result.Result<ChangeWorkflow, WorkflowRefusal> =>
  applyWorkflowOperation(workflow, operation, { by: "agent", at: AT });
const applied = (workflow: ChangeWorkflow, operation: WorkflowOperation): ChangeWorkflow => {
  const next = run(workflow, operation);
  if (Result.isFailure(next)) throw new Error(next.failure.message);
  return next.success;
};
const refusal = (workflow: ChangeWorkflow, operation: WorkflowOperation): WorkflowRefusal | undefined => {
  const next = run(workflow, operation);
  return Result.isFailure(next) ? next.failure : undefined;
};

test("several outcomes can lead to the same step, and several to the end", () => {
  const ending = workflowWith("[{ from: review, outcome: approved }, { from: review, outcome: rejected }]");
  expect(validateChangeWorkflow(ending).errors).toEqual([]);
  expect(endingsOf(ending)).toContainEqual({ step: "review", outcome: "approved" });
  expect(endingsOf(ending)).toContainEqual({ step: "review", outcome: "rejected" });
  const rejected = applied(ending, { op: "done", outcome: "rejected" });
  expect(rejected.status).toBe("finished");
  expect(rejected.history.at(-1)?.outcome).toBe("rejected");

  const same = workflowWith(
    "[{ from: review, to: ship, outcome: approved }, { from: review, to: ship, outcome: unclear }]",
  );
  expect(applied(same, { op: "done", outcome: "unclear" })).toMatchObject({
    current: "ship",
    history: [{ outcome: "unclear", to: "ship" }],
  });
});

test("an outcome that is not connected is a warning, and the step cannot be finished with it", () => {
  const workflow = workflowWith(
    "[{ from: review, to: ship, outcome: approved }, { from: review, outcome: rejected }]",
  );
  expect(validateChangeWorkflow(workflow)).toEqual({
    errors: [],
    warnings: ['the outcome "unclear" of "review" is not connected'],
  });
  expect(refusal(workflow, { op: "done", outcome: "unclear" })).toEqual({
    reason: "invalid",
    message: 'the outcome "unclear" of "Review" is not connected: connect it to a step or to the end first',
  });
  expect(refusal(workflow, { op: "done" })?.message).toBe(
    '"Review" needs an outcome: approved, rejected, unclear',
  );
  expect(refusal(workflow, { op: "done", outcome: "maybe" })?.reason).toBe("unknown-outcome");
  expect(renderWorkflowStep(workflow, (text) => text)).toContain(
    "  approved → Ship (ship)\n  rejected → (end of the workflow)\n  unclear → (not connected: the step cannot be finished this way)",
  );
  // With no edge at all it is no ending either, unlike a step that lists no outcomes.
  const loose = workflowWith("[]");
  expect(endingsOf(loose)).toEqual([{ step: "ship" }]);
  expect(refusal(loose, { op: "done", outcome: "approved" })?.reason).toBe("invalid");
  expect(refusal(loose, { op: "done" })?.reason).toBe("needs-outcome");
});

test("one edge without a name is taken by every outcome, named or not", () => {
  const workflow = workflowWith("[{ from: review, to: ship }]");
  expect(validateChangeWorkflow(workflow).warnings).toEqual([]);
  expect(applied(workflow, { op: "done", outcome: "unclear" }).history.at(-1)?.outcome).toBe("unclear");
  expect(applied(workflow, { op: "done" }).current).toBe("ship");
});

test("an edge names an outcome its step has; connecting with a new one adds it", () => {
  const typo = workflowWith("[{ from: review, to: ship, outcome: aproved }]");
  expect(validateChangeWorkflow(typo).errors).toEqual([
    '"review" has no outcome "aproved" (it has approved, rejected, unclear)',
  ]);
  const added = applied(workflowWith("[]"), { op: "connect", from: "review", to: "ship", outcome: "later" });
  expect(added.steps[0]?.outcomes).toEqual(["approved", "rejected", "unclear", "later"]);
  // Disconnecting takes the edge away, not the outcome.
  const apart = applied(added, { op: "disconnect", from: "review", outcome: "later" });
  expect(apart.steps[0]?.outcomes).toContain("later");
  expect(apart.edges).toEqual([]);
  // A step that lists none keeps having what its edges name.
  const unlisted = workflowWith("[]", "{ id: review, instructions: x }");
  const named = applied(unlisted, { op: "connect", from: "review", to: "ship", outcome: "later" });
  expect(named.steps[0]?.outcomes).toBeUndefined();
});

test("outcomes are read from and written to both files, each name once", () => {
  const file = parseWorkflowStepFile("---\nlabel: Review\noutcomes: [approved, rejected]\n---\nReview it.\n");
  if (Result.isFailure(file)) throw new Error(file.failure.reasons.join("; "));
  expect(file.success.outcomes).toEqual(["approved", "rejected"]);
  const written = parseWorkflowStepFile(serializeWorkflowStepFile(file.success));
  expect(Result.isSuccess(written) && written.success.outcomes).toEqual(["approved", "rejected"]);
  const workflow = workflowWith("[]");
  const reread = parseChangeWorkflow(serializeChangeWorkflow(workflow));
  expect(Result.isSuccess(reread) && reread.success).toEqual(workflow);

  const reasons = (outcomes: string): readonly string[] => {
    const parsed = parseWorkflowDefinition(`steps: [{ id: a, outcomes: ${outcomes} }]\n`);
    return Result.isFailure(parsed) ? parsed.failure.reasons : [];
  };
  expect(reasons("[a, b, a]")).toEqual(['steps[0].outcomes: "a" is listed twice']);
  expect(reasons("approved")).toEqual(["steps[0].outcomes: a list of names"]);
  expect(reasons("[]")).toEqual([]);
});

test("a template reads the outcomes from the step file, and says when one it names is gone", () => {
  const discover = (outcomes: string): WorkflowDiscovery =>
    mergeWorkflowFiles({
      templates: [
        {
          id: "t",
          source: "builtin",
          text: "steps: [{ id: r, step: review }]\nedges: [{ from: r, outcome: approved }]\n",
        },
      ],
      steps: [{ id: "review", source: "builtin", text: `---\nlabel: Review\n${outcomes}---\nx\n` }],
    });
  const listed = discover("outcomes: [approved, rejected]\n");
  expect(listed.templates[0]?.definition.steps[0]?.outcomes).toEqual(["approved", "rejected"]);
  expect(discover("outcomes: [accepted]\n").skippedTemplates[0]?.reasons).toEqual([
    '"r" has no outcome "approved" (it has accepted)',
  ]);

  // Save as template keeps the reference while the outcomes can be read back.
  const definition = listed.templates[0]!.definition;
  const step = definition.steps[0]!;
  const file = listed.steps[0]!.step;
  expect(matchesStepFile(definition, step, file)).toBe(true);
  expect(matchesStepFile(definition, { ...step, outcomes: ["approved"] }, file)).toBe(false);
  const silent = discover("").steps[0]!.step;
  expect(matchesStepFile(definition, { ...step, outcomes: ["approved"] }, silent)).toBe(true);
  expect(matchesStepFile(definition, step, silent)).toBe(false);
});
