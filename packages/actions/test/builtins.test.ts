import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";

import { builtinActionsDir } from "../src/node/index.ts";
import { parseActionFile, splitFrontmatter } from "../src/model.ts";
import { renderActionBody } from "../src/render.ts";

test("every shipped action is a valid action file", () => {
  const names = readdirSync(builtinActionsDir())
    .filter((n) => n.endsWith(".md"))
    .sort();
  expect(names).toEqual(["brief.prompt.md", "workflow.prompt.md"]);
  for (const name of names) {
    const parsed = parseActionFile(readFileSync(join(builtinActionsDir(), name), "utf8"));
    expect(Result.isSuccess(parsed)).toBe(true);
  }
});

test("the brief is the built-in its file says it is", () => {
  const parsed = parseActionFile(readFileSync(join(builtinActionsDir(), "brief.prompt.md"), "utf8"));
  expect(Result.isSuccess(parsed)).toBe(true);
  if (Result.isFailure(parsed)) return;
  expect(parsed.success.kind).toBe("prompt");
  expect(parsed.success.target).toBe("active");
  // No agent is started for it: it goes into the window you are on.
  expect(parsed.success.start).toBeUndefined();
  // Not submitted: the text waits in the agent's editor for you to read.
  expect(parsed.success.submit).toBe(false);
  expect(parsed.success.phases).toEqual(["Ideation"]);
});

test("the workflow built-in goes into the window you are on, starting nothing", () => {
  const parsed = parseActionFile(readFileSync(join(builtinActionsDir(), "workflow.prompt.md"), "utf8"));
  expect(Result.isSuccess(parsed)).toBe(true);
  if (Result.isFailure(parsed)) return;
  expect(parsed.success.kind).toBe("prompt");
  expect(parsed.success.target).toBe("active");
  expect(parsed.success.start).toBeUndefined();
  expect(parsed.success.submit).toBe(false);
});

test("the shipped brief names the change, its state and its plan", () => {
  const brief =
    splitFrontmatter(readFileSync(join(builtinActionsDir(), "brief.prompt.md"), "utf8"))?.body ?? "";
  const text = renderActionBody(
    brief,
    {
      id: "idea-prompt",
      title: "Prompt Me",
      branch: "idea-prompt",
      plan: "/changes/idea-prompt/PLAN.md",
      state: "Ideation",
    },
    "text",
  );
  expect(text).toContain("Prompt Me");
  expect(text).toContain("idea-prompt");
  expect(text).toContain("/changes/idea-prompt/PLAN.md");
  expect(text).toContain("Ideation");
  // A change with no title falls back to its id rather than leaving a hole in the prompt.
  expect(renderActionBody(brief, { id: "idea-prompt", plan: "/p/PLAN.md" }, "text")).toContain("idea-prompt");
});
