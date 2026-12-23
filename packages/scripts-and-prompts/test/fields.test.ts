/** The documentation the editor's panel shows, pinned to the vocabularies it documents
 * (`../src/fields.ts` → `../src/script.ts`, `../src/prompt.ts`). The fields themselves are pinned
 * at compile time — `fields.ts` keys each table by its type's fields, so a vocabulary change
 * without a docs change does not build. What cannot be pinned by type is pinned here, against each
 * parser's behavior: every documented field is one the parser validates, the documented values are
 * the ones it accepts and no others, and the documented defaults are what it returns. */
import { expect, test } from "bun:test";
import { Result } from "effect";

import { fieldValues, type FieldSpec } from "@corvi/markdown/fields";

import { promptFields, scriptFields } from "../src/fields.ts";
import type { InvalidFile } from "../src/common.ts";
import { parsePromptFile, type Prompt } from "../src/prompt.ts";
import { parseScriptFile, type Script } from "../src/script.ts";

const file = (frontmatter: string): string => `---\n${frontmatter}\n---\nDo the thing.\n`;

type Kind<T> = {
  readonly name: string;
  readonly fields: readonly FieldSpec[];
  readonly parse: (text: string) => Result.Result<T, InvalidFile>;
  /** A value of the wrong type for each field, in a file valid in every other one. */
  readonly probes: Readonly<Record<string, string>>;
  /** The other lines a file needs for this field's values to stand. */
  readonly context: (field: string, choice: string) => readonly string[];
};

const script: Kind<Script> = {
  name: "script",
  fields: scriptFields,
  parse: parseScriptFile,
  probes: {
    label: "label: 3",
    target: "label: A\ntarget: 3",
    phases: "label: A\nphases: 3",
    notify: "label: A\nnotify: 3",
    keepOpen: "label: A\nkeepOpen: 3",
    onCreate: "label: A\ntarget: new\nonCreate: 3",
    enabled: "label: A\nenabled: 3",
    pool: "label: A\ntarget: new\npool: 3",
    backend: "label: A\ntarget: new\nbackend: 3",
    container: "label: A\ntarget: new\ncontainer: 3",
  },
  // onCreate and where a window runs need a new window.
  context: (field) =>
    ["onCreate", "pool", "backend", "container"].includes(field) ? ["label: A", "target: new"] : ["label: A"],
};

const prompt: Kind<Prompt> = {
  name: "prompt",
  fields: promptFields,
  parse: parsePromptFile,
  probes: {
    label: "label: 3",
    target: "label: A\ntarget: 3",
    start: "label: A\nstart: 3",
    submit: "label: A\nsubmit: 3",
    phases: "label: A\nphases: 3",
    enabled: "label: A\nenabled: 3",
  },
  // A prompt into a new window takes a start.
  context: (field, choice) =>
    field === "target" && choice === "new" ? ["label: A", "start: pi"] : ["label: A"],
};

const reasonsOf = <T>(kind: Kind<T>, text: string): readonly string[] => {
  const parsed = kind.parse(text);
  if (Result.isSuccess(parsed)) throw new Error("expected the file to be refused");
  return parsed.failure.reasons;
};

const parsedRight = <T>(kind: Kind<T>, text: string): T => {
  const parsed = kind.parse(text);
  if (Result.isFailure(parsed)) throw new Error(`expected the file to parse: ${parsed.failure.reasons}`);
  return parsed.success;
};

const docsOf = (fields: readonly FieldSpec[], name: string): FieldSpec => {
  const found = fields.find((doc) => doc.name === name);
  if (found === undefined) throw new Error(`undocumented field: ${name}`);
  return found;
};

for (const kind of [script, prompt] as readonly Kind<unknown>[]) {
  test(`every documented ${kind.name} field is one the parser validates, by name`, () => {
    for (const doc of kind.fields) {
      if (doc.name === "body") continue;
      const probe = kind.probes[doc.name];
      if (probe === undefined) throw new Error(`no probe for ${doc.name} — the vocabulary grew?`);
      const reasons = reasonsOf(kind, file(probe));
      expect(
        reasons.some((reason) => reason.startsWith(`${doc.name}:`)),
        `refusing ${doc.name} must say ${doc.name}: — got ${JSON.stringify(reasons)}`,
      ).toBe(true);
    }
  });

  test(`the documented ${kind.name} values are the ones the parser accepts, and no others`, () => {
    for (const doc of kind.fields) {
      const values = fieldValues(doc.input);
      if (values.kind !== "choices") continue;
      const lineOf = (choice: string): string =>
        `${doc.name}: ${doc.input.kind === "choices" ? `[${choice}]` : choice}`;
      for (const choice of values.choices) {
        const lines = [...kind.context(doc.name, choice), lineOf(choice)];
        expect(
          Result.isSuccess(kind.parse(file(lines.join("\n")))),
          `${doc.name}: ${choice} must parse`,
        ).toBe(true);
      }
      // And the list is exhaustive: one value past its end is refused.
      const past = [...kind.context(doc.name, "Soon"), lineOf("Soon")];
      expect(reasonsOf(kind, file(past.join("\n"))).some((reason) => reason.startsWith(`${doc.name}:`))).toBe(
        true,
      );
    }
  });
}

test("the fields of the other type are not documented", () => {
  expect(scriptFields.map((doc) => doc.name)).not.toContain("submit");
  expect(scriptFields.map((doc) => doc.name)).not.toContain("start");
  expect(promptFields.map((doc) => doc.name)).not.toContain("notify");
  expect(promptFields.map((doc) => doc.name)).not.toContain("onCreate");
  for (const fields of [scriptFields, promptFields])
    expect(fields.map((doc) => doc.name)).not.toContain("kind");
});

test("the documented defaults are what an absent field means", () => {
  const plainPrompt = parsedRight(prompt, file("label: A"));
  expect(docsOf(promptFields, "target").defaultValue).toBe(plainPrompt.target);
  expect(docsOf(promptFields, "submit").defaultValue).toBe(String(plainPrompt.submit));
  // `start` has no default, not even for a prompt into an agent window.
  expect(parsedRight(prompt, file("label: A\ntarget: agent")).start).toBeUndefined();
  expect(docsOf(promptFields, "start").defaultValue).toBe("none");
  // An absent `phases` means every phase.
  expect(plainPrompt.phases).toBeUndefined();
  expect(docsOf(promptFields, "phases").defaultValue).toBe("every phase");
  expect(docsOf(promptFields, "enabled").defaultValue).toBe(String(plainPrompt.enabled));

  const plainScript = parsedRight(script, file("label: A"));
  expect(docsOf(scriptFields, "target").defaultValue).toBe(plainScript.target);
  expect(docsOf(scriptFields, "notify").defaultValue).toBe(String(plainScript.notify));
  expect(docsOf(scriptFields, "onCreate").defaultValue).toBe(String(plainScript.onCreate));
  expect(docsOf(scriptFields, "enabled").defaultValue).toBe(String(plainScript.enabled));
  // An absent `keepOpen` follows `notify`; a written one stands.
  expect(docsOf(scriptFields, "keepOpen").input).toEqual({ kind: "toggle", follows: "notify" });
  const keptOpen = (lines: string): boolean =>
    parsedRight(script, file(`label: A\ntarget: new\n${lines}`)).keepOpen;
  expect(keptOpen("notify: false")).toBe(false);
  expect(keptOpen("notify: true")).toBe(true);
  expect(keptOpen("notify: true\nkeepOpen: false")).toBe(false);
  expect(keptOpen("notify: false\nkeepOpen: true")).toBe(true);
  expect(keptOpen("notify: on-failure")).toBe(false);
  expect(keptOpen("notify: on-failure\nkeepOpen: true")).toBe(true);
});
