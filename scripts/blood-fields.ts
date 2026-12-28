/** Writes the fields of Corvi's configuration files for the window in Blood, which cannot read the
 * packages that declare them: `apps/desktop-blood/core/fields.blood`. `--check` only says whether the
 * file is as it would be written, as `apps/desktop-blood/test/fields.test.ts` does. */
import { readFileSync, writeFileSync } from "node:fs";

import { harnessProfileFields, subagentProfileFields } from "@corvi/agents/fields";
import { skillFields } from "@corvi/agents/skills";
import type { FieldInput, FieldSpec } from "@corvi/markdown/fields";
import { decisionFields, principleFields } from "@corvi/principles/model";
import { promptFields, scriptFields } from "@corvi/scripts-and-prompts/fields";
import { workflowStepFields } from "@corvi/change-workflow/fields";

export const FIELDS_FILE = new URL("../apps/desktop-blood/core/fields.blood", import.meta.url);

const KINDS: Readonly<Record<string, readonly FieldSpec[]>> = {
  script: scriptFields,
  prompt: promptFields,
  harness: harnessProfileFields,
  subagent: subagentProfileFields,
  step: workflowStepFields,
  principle: principleFields,
  decision: decisionFields,
  skill: skillFields,
};

const text = (value: string): string => JSON.stringify(value).replaceAll("$", "\\$");

/** What the field takes, beside its kind; what is left out is the default in `FieldSpec`. */
const inputOf = (input: FieldInput): readonly string[] => {
  switch (input.kind) {
    case "text":
      return [`note: ${text(input.note)}`, ...(input.multiline ? ["is_long: true"] : [])];
    case "toggle":
      return input.follows === undefined ? [] : [`follows: ${text(input.follows)}`];
    case "choice":
    case "choices":
      return [`choices: ${text(input.choices.join(" "))}`];
    case "list":
    case "body":
      return [`note: ${text(input.note)}`];
    case "section":
      return [`choices: ${text(input.modes.join(" "))}`, `note: ${text(input.note)}`];
  }
};

const written = (of: string, spec: FieldSpec): string => {
  const parts = [
    `of: ${text(of)}`,
    `name: ${text(spec.name)}`,
    `kind: ${text(spec.input.kind)}`,
    ...(spec.required ? ["is_required: true"] : []),
    ...(spec.defaultValue === undefined ? [] : [`fallback: ${text(spec.defaultValue)}`]),
    ...inputOf(spec.input),
  ];
  return `    FieldSpec {\n        ${parts.join(", ")}\n        about: ${text(spec.about)}\n    }`;
};

export const fieldsInBlood = (): string => {
  const all = Object.entries(KINDS).flatMap(([of, specs]) => specs.map((spec) => written(of, spec)));
  return [
    "/// The fields of Corvi's configuration files. Written by `bun scripts/blood-fields.ts` from the packages that own",
    "/// them: change them there.",
    "namespace corvi_core",
    "",
    `pub const FIELDS: [FieldSpec; ${all.length}] = [`,
    ...all,
    "]",
    "",
  ].join("\n");
};

if (import.meta.main) {
  const now = fieldsInBlood();
  if (!process.argv.includes("--check")) writeFileSync(FIELDS_FILE, now);
  else if (readFileSync(FIELDS_FILE, "utf8") !== now) {
    console.error("apps/desktop-blood/core/fields.blood is behind: run bun scripts/blood-fields.ts");
    process.exit(1);
  }
}
