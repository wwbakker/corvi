/** The profile field specs the editor's form, completion and panel read, pinned to the parsers
 * they describe. The fields themselves are pinned at compile time (the specs are keyed by the
 * profile types); what is pinned here is behavior: every closed set a spec offers is one the
 * parser accepts, `enabled` turns a file off, and its default is what an absent one means. */
import { expect, test } from "bun:test";
import { Result } from "effect";
import { fieldChoices, type FieldSpec } from "@corvi/markdown/fields";

import { harnessProfileFields, subagentProfileFields } from "../src/fields.ts";
import { parseHarnessProfileFile } from "../src/harnessProfileFile.ts";
import { parseSubagentProfileFile } from "../src/subagentProfile.ts";

const specOf = (specs: readonly FieldSpec[], name: string): FieldSpec => {
  const found = specs.find((spec) => spec.name === name);
  if (found === undefined) throw new Error(`no spec for ${name}`);
  return found;
};

const file = (lines: readonly string[]): string => `---\n${lines.join("\n")}\n---\nbody\n`;

test("every choice a subagent spec offers parses", () => {
  for (const name of ["harness", "phases", "enabled"]) {
    for (const choice of fieldChoices(specOf(subagentProfileFields, name).input) ?? []) {
      const line = name === "phases" ? `${name}: [${choice}]` : `${name}: ${choice}`;
      expect(Result.isSuccess(parseSubagentProfileFile(file(["label: A", line]))), line).toBe(true);
    }
  }
});

test("every choice a harness profile spec offers parses", () => {
  for (const name of ["harness", "enabled"]) {
    for (const choice of fieldChoices(specOf(harnessProfileFields, name).input) ?? []) {
      const line = `${name}: ${choice}`;
      expect(Result.isSuccess(parseHarnessProfileFile(file(["label: A", line]))), line).toBe(true);
    }
  }
});

test("enabled defaults to on, turns a file off, and must be a boolean", () => {
  const on = parseSubagentProfileFile(file(["label: A"]));
  const off = parseSubagentProfileFile(file(["label: A", "enabled: false"]));
  expect(Result.isSuccess(on) && on.success.enabled).toBe(true);
  expect(Result.isSuccess(off) && off.success.enabled).toBe(false);
  expect(specOf(subagentProfileFields, "enabled").defaultValue).toBe("true");
  const bad = parseSubagentProfileFile(file(["label: A", "enabled: soon"]));
  expect(Result.isFailure(bad) && bad.failure.reasons).toEqual(["enabled: a boolean"]);

  const harnessOn = parseHarnessProfileFile(file(["label: A"]));
  const harnessOff = parseHarnessProfileFile(file(["label: A", "enabled: false"]));
  expect(Result.isSuccess(harnessOn) && harnessOn.success.enabled).toBe(true);
  expect(Result.isSuccess(harnessOff) && harnessOff.success.enabled).toBe(false);
  expect(specOf(harnessProfileFields, "enabled").defaultValue).toBe("true");
  const harnessBad = parseHarnessProfileFile(file(["label: A", "enabled: 3"]));
  expect(Result.isFailure(harnessBad) && harnessBad.failure.reasons).toEqual(["enabled: a boolean"]);
});

test("the body of both profile kinds is the Markdown below the frontmatter, not a field", () => {
  expect(specOf(subagentProfileFields, "body").input.kind).toBe("body");
  expect(specOf(harnessProfileFields, "body").input.kind).toBe("body");
});
