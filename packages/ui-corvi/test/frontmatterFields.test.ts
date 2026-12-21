/** The text editor's completion from a kind's field specs (`frontmatterFields.ts`'s pure half): what it
 * offers at the caret, inside the frontmatter only. The lint half is `fieldProblems`, pinned in
 * packages/markdown/test/fields.test.ts. */
import { expect, test } from "bun:test";
import { promptFields } from "@corvi/scripts-and-prompts/fields";

import { fieldCompletions, type FieldCompletion } from "../src/editor/client/frontmatterFields.ts";

/** What completes where `|` stands, typed (not explicitly asked for) unless said otherwise. */
const at = (
  marked: string,
  explicit = false,
): {
  readonly from: number;
  readonly labels: readonly string[];
  readonly options: readonly FieldCompletion[];
} | null => {
  // Exactly one caret: the text is what stands around it.
  const pos = marked.indexOf("|");
  if (pos < 0 || marked.indexOf("|", pos + 1) >= 0) throw new Error(`one | marks the caret: ${marked}`);
  const text = marked.slice(0, pos) + marked.slice(pos + 1);
  const result = fieldCompletions(promptFields, text, pos, explicit);
  if (result === null) return null;
  return { from: result.from, labels: result.options.map((one) => one.label), options: result.options };
};

test("a key at a line's start offers the fields not written yet", () => {
  const offered = at("---\nlabel: A\nta|\n---\nbody\n");
  expect(offered?.labels).toContain("target");
  expect(offered?.labels).not.toContain("label");
  expect(offered?.labels).not.toContain("body");
  expect(offered?.from).toBe("---\nlabel: A\n".length);
  // An empty line offers only when asked.
  expect(at("---\nlabel: A\n|\n---\n")).toBeNull();
  expect(at("---\nlabel: A\n|\n---\n", true)?.labels).toContain("submit");
});

test("a value after its key offers the field's closed set", () => {
  expect(at("---\ntarget: |\n---\n")?.labels).toEqual(["active", "agent", "new"]);
  expect(at("---\nsubmit: t|\n---\n")?.labels).toEqual(["true", "false"]);
  // A free-text field has nothing to offer.
  expect(at("---\nstart: |\n---\n")).toBeNull();
});

test("right after the colon a value brings its own space", () => {
  const offered = at("---\ntarget:|\n---\n");
  expect(offered?.options.map((one) => one.apply)).toEqual([" active", " agent", " new"]);
});

test("a list's items come from its set, in a flow list or a block list", () => {
  expect(at("---\nphases: [|]\n---\n")?.labels).toContain("Ideation");
  expect(at("---\nphases: [ |]\n---\n")?.labels).toContain("Ideation");
  expect(at("---\nphases: [ Ideation, V|]\n---\n")?.labels).toContain("Verification");
  expect(at("---\nphases:\n  - |\n---\n")?.labels).toContain("Blocked");
});

test("outside the frontmatter nothing completes", () => {
  expect(at("---\nlabel: A\n---\nki|\n", true)).toBeNull();
  expect(at("no frontmatter ki|", true)).toBeNull();
});
