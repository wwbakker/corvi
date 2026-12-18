import { expect, test } from "bun:test";
import { Result } from "effect";

import {
  mergeHarnessProfileFields,
  parseHarnessProfileFields,
  type HarnessProfileFields,
} from "../src/harnessProfileFields.ts";
import { parseHarnessProfileFile } from "../src/harnessProfileFile.ts";

/** The fields of a frontmatter object, without the profile it is based on (which is not a setting). */
const fieldsOf = (source: Record<string, unknown>): HarnessProfileFields => {
  const parsed = parseHarnessProfileFields(source);
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  const { basedOnHarnessProfile: _base, ...fields } = parsed.success;
  return fields;
};

test("a harness profile file parses the whole vocabulary, and the body is notes", () => {
  const parsed = parseHarnessProfileFile(
    [
      "---",
      "label: Reviewer environment",
      "basedOnHarnessProfile: pi-bare",
      "harness: pi",
      "model: mistral/deepseek-v4-1-flash-1017",
      "effort: low",
      "enabledModels: [deepseek/deepseek-flash, zai/glm-5.3-flash]",
      "instructions: |",
      "  Be terse.",
      "extensions: { mode: none, include: [some-extension] }",
      "skills: { exclude: [spiega] }",
      "packages: { mode: all, exclude: [pi-footer-wessel] }",
      "mcp: { mode: none }",
      "---",
      "Free-form notes for the reader.",
    ].join("\n"),
  );
  expect(Result.isSuccess(parsed)).toBe(true);
  if (!Result.isSuccess(parsed)) return;
  expect(parsed.success.label).toBe("Reviewer environment");
  expect(parsed.success.basedOnHarnessProfile).toBe("pi-bare");
  expect(parsed.success.harness).toBe("pi");
  expect(parsed.success.model).toBe("mistral/deepseek-v4-1-flash-1017");
  expect(parsed.success.effort).toBe("low");
  expect(parsed.success.enabledModels).toEqual(["deepseek/deepseek-flash", "zai/glm-5.3-flash"]);
  expect(parsed.success.instructions).toBe("Be terse.\n");
  expect(parsed.success.extensions).toEqual({ mode: "none", include: ["some-extension"], exclude: [] });
  expect(parsed.success.skills).toEqual({ include: [], exclude: ["spiega"] });
  expect(parsed.success.packages).toEqual({ mode: "all", include: [], exclude: ["pi-footer-wessel"] });
  expect(parsed.success.mcp).toEqual({ mode: "none", include: [], exclude: [] });
});

test("a file that is not a harness is refused with the reasons", () => {
  const noFrontmatter = parseHarnessProfileFile("just notes");
  expect(Result.isFailure(noFrontmatter)).toBe(true);

  const noLabel = parseHarnessProfileFile("---\nharness: pi\n---\nnotes");
  expect(Result.isFailure(noLabel)).toBe(true);
  if (Result.isFailure(noLabel)) expect(noLabel.failure.reasons.join("; ")).toContain("label");

  // Any harness id parses: which harnesses there are is the registry's, and discovery reports an
  // unknown one. A value that is not an id is still refused.
  expect(Result.isSuccess(parseHarnessProfileFile("---\nlabel: X\nharness: cursor\n---\nnotes"))).toBe(true);
  const badAgent = parseHarnessProfileFile("---\nlabel: X\nharness: 7\n---\nnotes");
  expect(Result.isFailure(badAgent)).toBe(true);
  if (Result.isFailure(badAgent)) expect(badAgent.failure.reasons.join("; ")).toContain("harness");

  const badSection = parseHarnessProfileFile("---\nlabel: X\nharness: pi\nskills: [spiega]\n---\nnotes");
  expect(Result.isFailure(badSection)).toBe(true);
  if (Result.isFailure(badSection)) expect(badSection.failure.reasons.join("; ")).toContain("skills");

  const badInclude = parseHarnessProfileFile(
    "---\nlabel: X\nharness: pi\nmcp: { include: spiega }\n---\nnotes",
  );
  expect(Result.isFailure(badInclude)).toBe(true);
  if (Result.isFailure(badInclude)) expect(badInclude.failure.reasons.join("; ")).toContain("include");
});

test("an absent section is empty; a present one keeps its lists", () => {
  expect(fieldsOf({})).toEqual({
    extensions: { include: [], exclude: [] },
    skills: { include: [], exclude: [] },
    packages: { include: [], exclude: [] },
    mcp: { include: [], exclude: [] },
  });
  const fields = fieldsOf({ skills: null });
  expect(fields.skills).toEqual({ include: [], exclude: [] });
});

test("a child mode replaces the section; without one, lists append to the parent's", () => {
  const parent = fieldsOf({
    extensions: { mode: "all", exclude: ["noisy"] },
    skills: { mode: "none", include: ["spiega"] },
  });
  const childMode = fieldsOf({ extensions: { mode: "none", include: ["mine"] } });
  const mergedMode = mergeHarnessProfileFields(parent, childMode);
  expect(mergedMode.extensions).toEqual({ mode: "none", include: ["mine"], exclude: [] });

  const childLists = fieldsOf({ extensions: { exclude: ["mine"] }, skills: { exclude: ["other"] } });
  const mergedLists = mergeHarnessProfileFields(parent, childLists);
  expect(mergedLists.extensions).toEqual({ mode: "all", include: [], exclude: ["noisy", "mine"] });
  expect(mergedLists.skills).toEqual({ mode: "none", include: ["spiega"], exclude: ["other"] });
});

test("scalars: the child wins, and an absent child inherits", () => {
  const parent = fieldsOf({ model: "parent/model", effort: "high", instructions: "parent rules" });
  const child = fieldsOf({ effort: "low", instructions: "" });
  const merged = mergeHarnessProfileFields(parent, child);
  expect(merged.model).toBe("parent/model");
  expect(merged.effort).toBe("low");
  expect(merged.instructions).toBe("");
});

test("the skills section takes four modes; the other sections keep all and none", () => {
  for (const mode of ["all", "harness", "corvi", "none"] as const) {
    expect(fieldsOf({ skills: { mode } }).skills).toEqual({ mode, include: [], exclude: [] });
  }
  const reasons = (source: Record<string, unknown>): string => {
    const parsed = parseHarnessProfileFields(source);
    return Result.isFailure(parsed) ? parsed.failure.reasons.join("; ") : "";
  };
  expect(reasons({ skills: { mode: "some" } })).toBe("skills.mode: all, harness, corvi or none");
  expect(reasons({ extensions: { mode: "corvi" } })).toBe("extensions.mode: all or none");
  expect(reasons({ mcp: { mode: "harness" } })).toBe("mcp.mode: all or none");
});
