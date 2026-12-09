/** The workflow step specs the editor's form, completion and panel read, pinned to the parser:
 * every closed set a spec offers parses, and the specs name the parser's fields. */
import { expect, test } from "bun:test";
import { Result } from "effect";
import { fieldChoices } from "@corvi/markdown/fields";

import { workflowStepFields } from "../src/fields.ts";
import { parseWorkflowStepFile } from "../src/model.ts";

test("every choice a workflow step spec offers parses, and an unknown one is refused", () => {
  for (const spec of workflowStepFields) {
    const choices = fieldChoices(spec.input);
    if (choices === undefined) continue;
    for (const choice of choices) {
      const parsed = parseWorkflowStepFile(`---\nlabel: A\n${spec.name}: ${choice}\n---\n`);
      expect(Result.isSuccess(parsed), `${spec.name}: ${choice}`).toBe(true);
    }
    const refused = parseWorkflowStepFile(`---\nlabel: A\n${spec.name}: soon\n---\n`);
    expect(Result.isFailure(refused), `${spec.name}: soon`).toBe(true);
  }
});

test("the specs document the step's fields, its instructions as the body", () => {
  expect(workflowStepFields.map((spec) => spec.name)).toEqual([
    "label",
    "kind",
    "halt",
    "phase",
    "outcomes",
    "enabled",
    "body",
  ]);
});
