/** The text editor's half of a file kind's field specs (`@corvi/markdown/fields`): inside the
 * frontmatter, completion offers the kind's field names at the start of a line and a field's
 * values after its colon (or after a list item's dash, for a list drawn from a closed set); and
 * lint underlines what the specs can tell is wrong — YAML that does not parse, a key the kind
 * does not have, a value outside its set, a required field that is missing.
 *
 * Built once per kind and handed to `MarkdownEditor`'s `extensions`; the specs are the same ones
 * the documentation panel and the form read. */
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { linter, type Diagnostic } from "@codemirror/lint";
import type { Extension } from "@codemirror/state";
import { fieldChoices, fieldProblems, frontmatterRange, type FieldSpec } from "@corvi/markdown/fields";

/** The top-level key a list item belongs to: the nearest line above that starts at column zero. */
const ownerKey = (lines: readonly string[]): string | undefined => {
  for (let index = lines.length - 1; index >= 0; index--) {
    const match = /^([A-Za-z][\w-]*)\s*:/.exec(lines[index] ?? "");
    if (match) return match[1];
    if (/^\S/.test(lines[index] ?? "")) return undefined;
  }
  return undefined;
};

/** One thing to offer: CodeMirror's completion shape, without CodeMirror. */
export type FieldCompletion = {
  readonly label: string;
  readonly type: "property" | "enum";
  readonly detail?: string;
  readonly info?: string;
  readonly apply?: string;
};

const valueOptions = (spec: FieldSpec): readonly FieldCompletion[] =>
  (fieldChoices(spec.input) ?? []).map((choice) => ({ label: choice, type: "enum" }));

/** What completes at `pos` in `text`, from the specs: where the word being completed starts and
 * what to offer; `null` outside the frontmatter, or where nothing fits. `explicit` is a request
 * (Ctrl-Space) rather than typing, which alone opens the list on an empty line. Pure, so it
 * reads the same in the editor and in a test. */
export const fieldCompletions = (
  specs: readonly FieldSpec[],
  text: string,
  pos: number,
  explicit: boolean,
): { readonly from: number; readonly options: readonly FieldCompletion[] } | null => {
  const range = frontmatterRange(text);
  if (range === undefined || pos < range.from || pos > range.to) return null;
  const lineFrom = text.lastIndexOf("\n", pos - 1) + 1;
  const line = { from: lineFrom };
  const before = text.slice(lineFrom, pos);
  const fields = specs.filter((spec) => spec.input.kind !== "body");

  // A key at the start of a line: every field not already written.
  const key = /^([A-Za-z][\w-]*)?$/.exec(before);
  if (key) {
    if (!explicit && key[1] === undefined) return null;
    const written = new Set(
      text
        .slice(range.from, range.to)
        .split("\n")
        .map((one) => /^([A-Za-z][\w-]*)\s*:/.exec(one)?.[1])
        .filter((one): one is string => one !== undefined),
    );
    return {
      from: line.from,
      options: fields
        .filter((spec) => !written.has(spec.name))
        .map((spec) => ({
          label: spec.name,
          type: "property",
          detail: spec.required
            ? "required"
            : spec.defaultValue === undefined
              ? ""
              : `default: ${spec.defaultValue}`,
          info: spec.about,
          apply: `${spec.name}: `,
        })),
    };
  }

  // A value after `key:`, for a field with a closed set (a flow list's item included).
  const value = /^([A-Za-z][\w-]*)\s*:(\s*)(\[\s*(?:[^\]]*,\s*)?)?([\w-]*)$/.exec(before);
  if (value) {
    const spec = fields.find((one) => one.name === value[1]);
    if (spec === undefined) return null;
    // Right after the colon a value needs its space, or YAML reads `kind:prompt` as one word.
    const spaced = value[2] === "" && value[3] === undefined;
    const options = valueOptions(spec).map((option) =>
      spaced ? { ...option, apply: ` ${option.label}` } : option,
    );
    if (options.length === 0) return null;
    return { from: pos - (value[4]?.length ?? 0), options };
  }

  // A block list's item under a key whose items come from a closed set.
  const item = /^\s+-\s*([\w-]*)$/.exec(before);
  if (item) {
    const lines = text.slice(range.from, line.from).split("\n");
    const owner = ownerKey(lines);
    const spec = fields.find((one) => one.name === owner);
    if (spec === undefined || spec.input.kind !== "choices") return null;
    return {
      from: pos - (item[1]?.length ?? 0),
      options: valueOptions(spec),
    };
  }
  return null;
};

/** The CodeMirror source: the completions above, kept open while a word is typed. */
export const completeField =
  (specs: readonly FieldSpec[]) =>
  (context: CompletionContext): CompletionResult | null => {
    const found = fieldCompletions(specs, context.state.doc.toString(), context.pos, context.explicit);
    return found === null ? null : { from: found.from, options: [...found.options], validFor: /^[\w-]*$/ };
  };

/** Completion and lint for one kind's frontmatter. */
export const frontmatterFields = (specs: readonly FieldSpec[]): Extension => [
  autocompletion({ override: [completeField(specs)], activateOnTyping: true }),
  linter(
    (view): readonly Diagnostic[] =>
      fieldProblems(view.state.doc.toString(), specs).map((problem) => ({
        from: Math.min(problem.from, view.state.doc.length),
        to: Math.min(problem.to, view.state.doc.length),
        severity: problem.level,
        message: problem.message,
      })),
    { delay: 300 },
  ),
];
