import { expect, test } from "bun:test";

import { splitFrontmatter } from "../src/frontmatter.ts";
import {
  fieldProblems,
  fieldSpecs,
  fieldValues,
  frontmatterRange,
  writeBody,
  writeField,
  writeFrontmatterScalars,
  writeYamlKey,
  writeYamlScalars,
  type FieldSpec,
} from "../src/fields.ts";

const specs: readonly FieldSpec[] = fieldSpecs({
  label: { required: true, about: "Its name.", input: { kind: "text", note: "free text" } },
  kind: { required: true, about: "What it is.", input: { kind: "choice", choices: ["prompt", "command"] } },
  submit: { required: false, about: "Press Enter.", input: { kind: "toggle" }, defaultValue: "false" },
  phases: {
    required: false,
    about: "When.",
    input: { kind: "choices", choices: ["Ideation", "Implementation"] },
  },
  body: { required: false, about: "What it says.", input: { kind: "body", note: "free text" } },
});

const file =
  "---\n# how the menu names it\nlabel: Review # short\nkind: prompt\ndescription: for pi\n---\nDo it.\n";

test("specs keep their declaration order and name", () => {
  expect(specs.map((spec) => spec.name)).toEqual(["label", "kind", "submit", "phases", "body"]);
  expect(fieldValues({ kind: "toggle" })).toEqual({ kind: "choices", choices: ["true", "false"] });
  expect(fieldValues({ kind: "list", note: "a model id" })).toEqual({ kind: "text", note: "a model id" });
});

test("setting a field keeps comments, order, unknown keys and the body", () => {
  const changed = writeField(file, "label", "Deep review");
  expect(changed).toBe(
    "---\n# how the menu names it\nlabel: Deep review # short\nkind: prompt\ndescription: for pi\n---\nDo it.\n",
  );
  const added = writeField(file, "submit", true);
  expect(added).toBe(
    "---\n# how the menu names it\nlabel: Review # short\nkind: prompt\ndescription: for pi\nsubmit: true\n---\nDo it.\n",
  );
});

test("undefined removes a field, and a value YAML would misread is quoted", () => {
  expect(writeField(file, "description", undefined)).toBe(
    "---\n# how the menu names it\nlabel: Review # short\nkind: prompt\n---\nDo it.\n",
  );
  const numeric = writeField(file, "label", "3");
  expect(splitFrontmatter(numeric ?? "")?.fields).toMatchObject({ label: "3" });
  const boolean = writeField(file, "label", "true");
  expect(splitFrontmatter(boolean ?? "")?.fields).toMatchObject({ label: "true" });
});

test("a flow list stays a flow list", () => {
  const text = "---\nlabel: A\nphases: [Ideation]\n---\n";
  expect(writeField(text, "phases", ["Ideation", "Implementation"])).toBe(
    "---\nlabel: A\nphases: [ Ideation, Implementation ]\n---\n",
  );
});

test("a file without frontmatter gets one, and invalid YAML is not guessed at", () => {
  expect(writeField("Just a body.", "label", "A")).toBe("---\nlabel: A\n---\nJust a body.");
  expect(writeField("", "label", "A")).toBe("---\nlabel: A\n---\n");
  expect(writeField("---\nlabel: [unclosed\n---\nbody", "label", "A")).toBeUndefined();
  // Removing the last field still leaves a block the splitter reads.
  const emptied = writeField("---\nlabel: A\n---\nbody\n", "label", undefined);
  expect(emptied).toBe("---\n\n---\nbody\n");
  expect(splitFrontmatter(emptied ?? "")?.body).toBe("body");
});

test("the body is replaced as typed, keeping the frontmatter as written", () => {
  expect(writeBody(file, "Do it twice. ")).toBe(
    "---\n# how the menu names it\nlabel: Review # short\nkind: prompt\ndescription: for pi\n---\nDo it twice. \n",
  );
  expect(writeBody("---\nlabel: A\n---\n\nOld.\n", "New.")).toBe("---\nlabel: A\n---\n\nNew.\n");
  expect(writeBody("---\nlabel: A\n---\nOld.\n", "")).toBe("---\nlabel: A\n---\n");
  expect(writeBody("no frontmatter", "B")).toBe("---\n\n---\nB\n");
});

test("the frontmatter's range is where its YAML sits", () => {
  const range = frontmatterRange("---\nlabel: A\n---\nbody");
  expect(range).toEqual({ from: 4, to: 12 });
  expect(frontmatterRange("no frontmatter")).toBeUndefined();
});

test("problems: unknown keys, values outside their set, missing required fields, bad YAML", () => {
  const text = "---\nlabel: A\nkind: script\nsubmit: soon\nphases: [Ideation, Later]\nextra: 1\n---\n";
  const problems = fieldProblems(text, specs);
  const at = (message: string): string => {
    const found = problems.find((problem) => problem.message.startsWith(message));
    if (found === undefined) throw new Error(`no problem "${message}" in ${JSON.stringify(problems)}`);
    return text.slice(found.from, found.to);
  };
  expect(at("kind: script")).toBe("script");
  expect(at("submit: true or false")).toBe("soon");
  expect(at("phases: Later")).toBe("Later");
  expect(at("extra: not a field")).toBe("extra");
  expect(problems.find((one) => one.message.startsWith("extra"))?.level).toBe("info");
  expect(problems).toHaveLength(4);

  expect(fieldProblems("---\nkind: prompt\n---\n", specs).map((one) => one.message)).toEqual([
    "label: required",
  ]);
  expect(fieldProblems("---\nlabel: [unclosed\n---\n", specs)).not.toHaveLength(0);
  expect(fieldProblems("no frontmatter", specs)).toEqual([]);
  expect(fieldProblems(file, specs).map((one) => one.message)).toEqual([
    "description: not a field Corvi reads here",
  ]);
});

test("frontmatter that is not a set of fields is not guessed at, and never throws", () => {
  expect(writeField("---\nhello\n---\n", "label", "A")).toBeUndefined();
  expect(writeField("---\n- a\n- b\n---\n", "label", "A")).toBeUndefined();
  expect(writeField("---\n- a\n---\n", "label", undefined)).toBeUndefined();
});

test("writing the body is idempotent, whatever line breaks it starts with", () => {
  let text = "---\nlabel: A\n---\nx\n";
  text = writeBody(text, "\nabc");
  expect(text).toBe("---\nlabel: A\n---\nabc\n");
  expect(writeBody(text, "\nabcd")).toBe("---\nlabel: A\n---\nabcd\n");
  // A blank line between the block and the body stays one blank line.
  const spaced = writeBody("---\nlabel: A\n---\n\n\n\nOld.\n", "\n\nNew.");
  expect(spaced).toBe("---\nlabel: A\n---\n\nNew.\n");
  expect(writeBody(spaced, "New.")).toBe(spaced);
});

test("problems: a toggle takes a YAML boolean, and a closed set takes scalars", () => {
  const messages = (frontmatter: string): string[] =>
    fieldProblems(`---\nlabel: A\nkind: prompt\n${frontmatter}\n---\n`, specs).map((one) => one.message);
  expect(messages('submit: "true"')).toEqual(["submit: true or false, unquoted"]);
  expect(messages("submit: true")).toEqual([]);
  expect(messages("submit:")).toEqual([]);
  expect(messages("phases: { a: 1 }")).toEqual(["phases: a list of Ideation, Implementation"]);
  expect(messages("phases: [[Ideation]]")).toEqual(["phases: each one of Ideation, Implementation"]);
  expect(fieldProblems("---\nlabel: A\nkind: [prompt]\n---\n", specs).map((one) => one.message)).toEqual([
    "kind: one of prompt, command",
  ]);
});

test("problems: a closed set's true and false are YAML booleans, not quoted words", () => {
  const mixed = fieldSpecs({
    notify: {
      required: false,
      about: "Call you.",
      input: { kind: "choice", choices: ["false", "true", "on-failure"] },
    },
  });
  const messages = (line: string): string[] =>
    fieldProblems(`---\n${line}\n---\n`, mixed).map((one) => one.message);
  expect(messages("notify: true")).toEqual([]);
  expect(messages("notify: false")).toEqual([]);
  expect(messages("notify: on-failure")).toEqual([]);
  expect(messages('notify: "true"')).toEqual(["notify: true, unquoted"]);
  expect(messages("notify: 'false'")).toEqual(["notify: false, unquoted"]);
  expect(messages("notify: maybe")).toEqual(["notify: maybe is not one of false, true, on-failure"]);
});

test("a YAML document's scalars are set in place, in flow and block style, comments kept", () => {
  const text = [
    "# the shipped feature",
    "label: Feature",
    "steps:",
    "  - { id: plan, step: plan } # flow",
    "  - id: review",
    "    step: agent-review # block",
    "",
  ].join("\n");
  expect(
    writeYamlScalars(text, [
      { path: ["steps", 0, "step"], value: "workflow-steps/plan" },
      { path: ["steps", 1, "step"], value: "strict" },
    ]),
  ).toBe(
    [
      "# the shipped feature",
      "label: Feature",
      "steps:",
      "  - { id: plan, step: workflow-steps/plan } # flow",
      "  - id: review",
      "    step: strict # block",
      "",
    ].join("\n"),
  );
  // Nothing is guessed: not YAML, or a path that is not a scalar, changes nothing.
  expect(writeYamlScalars("a: [unclosed", [{ path: ["a"], value: "x" }])).toBeUndefined();
  expect(writeYamlScalars(text, [{ path: ["steps"], value: "x" }])).toBeUndefined();
});

test("a top-level YAML key is set, added first, or removed, and the rest stays as written", () => {
  const text = "# mine\nlabel: Feature\nsteps: [{ id: a }]\n";
  expect(writeYamlKey(text, "enabled", false)).toBe(
    "# mine\nenabled: false\nlabel: Feature\nsteps: [ { id: a } ]\n",
  );
  const off = "label: Feature\nenabled: false\nsteps: []\n";
  expect(writeYamlKey(off, "enabled", undefined)).toBe("label: Feature\nsteps: []\n");
  expect(writeYamlKey(off, "label", "Other")).toBe("label: Other\nenabled: false\nsteps: []\n");
  expect(writeYamlKey("- a\n- b\n", "enabled", false)).toBeUndefined();
});

test("a nested frontmatter scalar is rewritten in place, comments, order and body kept", () => {
  const text =
    "---\nsummary: S\nfrom:\n  # the first\n  - id: simplicity\n    because: b\n  - id: other\n    because: c\ncontext: x\n---\n\nBody\n";
  expect(writeFrontmatterScalars(text, [{ path: ["from", 0, "id"], value: "principles/simple" }])).toBe(
    "---\nsummary: S\nfrom:\n  # the first\n  - id: principles/simple\n    because: b\n  - id: other\n    because: c\ncontext: x\n---\n\nBody\n",
  );
  expect(writeFrontmatterScalars(text, [{ path: ["from", 5, "id"], value: "x" }])).toBeUndefined();
  expect(writeFrontmatterScalars("no frontmatter", [{ path: ["a"], value: "x" }])).toBeUndefined();
});
