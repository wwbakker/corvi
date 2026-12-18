import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";

import { builtinScriptsAndPromptsDir } from "../src/node/index.ts";
import { parsePromptFile } from "../src/prompt.ts";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import { renderTemplate } from "../src/render.ts";

const shipped = (name: string): string => readFileSync(join(builtinScriptsAndPromptsDir(), name), "utf8");

test("every shipped file is a valid prompt, and none says its kind", () => {
  const names = readdirSync(builtinScriptsAndPromptsDir())
    .filter((n) => n.endsWith(".md"))
    .sort();
  expect(names).toEqual(["brief.prompt.md", "workflow.prompt.md"]);
  for (const name of names) {
    expect(Result.isSuccess(parsePromptFile(shipped(name)))).toBe(true);
    expect(shipped(name)).not.toMatch(/^kind:/m);
  }
});

test("the brief is the built-in its file says it is", () => {
  const parsed = parsePromptFile(shipped("brief.prompt.md"));
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success.target).toBe("active");
  // No agent is started for it: it goes into the window you are on.
  expect(parsed.success.start).toBeUndefined();
  // Not submitted: the text waits in the agent's editor for you to read.
  expect(parsed.success.submit).toBe(false);
  expect(parsed.success.phases).toEqual(["Ideation"]);
});

test("the workflow built-in goes into the window you are on, starting nothing", () => {
  const parsed = parsePromptFile(shipped("workflow.prompt.md"));
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success.target).toBe("active");
  expect(parsed.success.start).toBeUndefined();
  expect(parsed.success.submit).toBe(false);
});

test("the shipped brief names the change, its state and its plan", () => {
  const brief = splitFrontmatter(shipped("brief.prompt.md"))?.body ?? "";
  const text = renderTemplate(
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
  expect(renderTemplate(brief, { id: "idea-prompt", plan: "/p/PLAN.md" }, "text")).toContain("idea-prompt");
});
