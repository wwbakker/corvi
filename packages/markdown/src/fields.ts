/** The fields a frontmatter document kind knows, declared once: the documentation panel, the form
 * and the text editor's completion and lint all read the same declaration.
 *
 * A kind (scripts, prompts, harness and subagent profiles, workflow steps) declares one `FieldEntry` per
 * field, keyed by its own type's fields, and turns them into `FieldSpec`s with `fieldSpecs`. The
 * kind's parser stays the authority on what a valid file is; the specs say what each field is
 * for and what to type there.
 *
 * The edits below change one field of a file's text and leave everything else as written:
 * comments, key order, the keys the spec does not know and the body. They are total — a
 * frontmatter block that is not YAML is `undefined`, never a throw.
 *
 * Pure and browser-safe: `yaml` and nothing else. */
import { isMap, isScalar, isSeq, parseDocument, type Document } from "yaml";

/** What a field takes, and so which input the form shows for it. */
export type FieldInput =
  /** A string; `note` says what to type. `multiline` asks for a text area. */
  | { readonly kind: "text"; readonly note: string; readonly multiline?: boolean }
  /** `true` or `false`. */
  | {
      readonly kind: "toggle";
      /** The toggle whose value an absent one takes, in place of a fixed default. */
      readonly follows?: string;
    }
  /** One of a closed set of literals. */
  | { readonly kind: "choice"; readonly choices: readonly string[] }
  /** A list drawn from a closed set of literals. */
  | { readonly kind: "choices"; readonly choices: readonly string[] }
  /** A list; `note` says what one item is. Its items are free strings, or what `item` says. */
  | { readonly kind: "list"; readonly note: string; readonly item?: ListItem }
  /** `{ mode?, include?: [..], exclude?: [..] }`: `modes` are the modes it takes, `note` says what
   * the names name. */
  | { readonly kind: "section"; readonly modes: readonly string[]; readonly note: string }
  /** The Markdown below the frontmatter; `note` says what it holds. */
  | { readonly kind: "body"; readonly note: string };

/** What one item of a list is when it is not a free string: a number (written as a number), or a
 * record of a few named fields, each a string or a boolean (a mount's `source`, `target`,
 * `readOnly`). */
export type ListItem =
  { readonly kind: "number" } | { readonly kind: "record"; readonly fields: readonly RecordField[] };

export type RecordField = {
  readonly name: string;
  readonly kind: "text" | "toggle";
  /** What to type, or what the toggle says. */
  readonly note: string;
};

/** What a kind says about one of its fields. */
export type FieldEntry = {
  /** Whether a file without it is not one of the kind. */
  readonly required: boolean;
  /** What the field is for, including how it behaves with the others. */
  readonly about: string;
  /** What it takes. */
  readonly input: FieldInput;
  /** What an absent field means; omitted where absence needs no explanation. */
  readonly defaultValue?: string;
};

/** One field, named: a frontmatter key, or `body` for the body. */
export type FieldSpec = FieldEntry & { readonly name: string };

/** The specs in declaration order, from a kind's entries keyed by its field names. */
export const fieldSpecs = (entries: Readonly<Record<string, FieldEntry>>): readonly FieldSpec[] =>
  Object.entries(entries).map(([name, entry]): FieldSpec => ({ name, ...entry }));

/** What the documentation shows as a field's values: its literals, or words that say what to type. */
export type FieldValues =
  | { readonly kind: "choices"; readonly choices: readonly string[] }
  | { readonly kind: "text"; readonly note: string };

const TOGGLE: readonly string[] = ["true", "false"];
const BOOLEAN_WORDS = TOGGLE;

export const fieldValues = (input: FieldInput): FieldValues => {
  switch (input.kind) {
    case "toggle":
      return { kind: "choices", choices: TOGGLE };
    case "choice":
    case "choices":
      return { kind: "choices", choices: input.choices };
    case "section":
      return { kind: "text", note: `mode: ${input.modes.join(", ")}; ${input.note}` };
    case "text":
    case "list":
    case "body":
      return { kind: "text", note: input.note };
  }
};

/** The literals a field's value (or a list item of it) may be, when the set is closed. */
export const fieldChoices = (input: FieldInput): readonly string[] | undefined =>
  input.kind === "toggle"
    ? TOGGLE
    : input.kind === "choice" || input.kind === "choices"
      ? input.choices
      : undefined;

/** A file cut into its parts, raw: the YAML between the `---` lines and everything after the
 * closing one. `opener` is the opening line with its line ending, so offsets into the YAML map
 * back to the file. */
type Parts = {
  readonly opener: string;
  readonly yaml: string;
  readonly closer: string;
  readonly rest: string;
};

const PARTS = /^(---\r?\n)([\s\S]*?)(\r?\n---)(?=\r?\n|$)([\s\S]*)$/;

const partsOf = (text: string): Parts | undefined => {
  const match = PARTS.exec(text);
  if (!match) return undefined;
  return { opener: match[1] ?? "", yaml: match[2] ?? "", closer: match[3] ?? "", rest: match[4] ?? "" };
};

/** Where the frontmatter's YAML sits in the file, as offsets; `undefined` without the `---` pair. */
export const frontmatterRange = (
  text: string,
): { readonly from: number; readonly to: number } | undefined => {
  const parts = partsOf(text);
  if (parts === undefined) return undefined;
  return { from: parts.opener.length, to: parts.opener.length + parts.yaml.length };
};

/** The frontmatter as a document whose fields can be changed: YAML that parses to a set of
 * `key: value` fields (or to nothing yet). A scalar or a list has no field to change. */
const documentOf = (yaml: string): Document | undefined => {
  const document = parseDocument(yaml);
  if (document.errors.length > 0) return undefined;
  return document.contents === null || isMap(document.contents) ? document : undefined;
};

const printed = (document: Document): string => {
  const contents = document.contents;
  if (contents === null || (isMap(contents) && contents.items.length === 0)) return "";
  return document.toString().replace(/\n$/, "");
};

/** The text with one frontmatter field set to `value`, or removed when `value` is `undefined`.
 * A file without frontmatter gets one, its text kept as the body. `undefined` when the
 * frontmatter is not a YAML set of fields: there is no field to change without guessing at the
 * rest. */
export const writeField = (text: string, name: string, value: unknown): string | undefined => {
  const parts = partsOf(text) ?? {
    opener: "---\n",
    yaml: "",
    closer: "\n---",
    rest: text === "" ? "\n" : `\n${text}`,
  };
  const document = documentOf(parts.yaml);
  if (document === undefined) return undefined;
  if (value === undefined) document.delete(name);
  else if (document.has(name)) {
    // Keep the node (and its comments) when the value is a plain scalar; replace it otherwise.
    const node = document.get(name, true);
    if (
      isScalar(node) &&
      (typeof value === "string" || typeof value === "boolean" || typeof value === "number")
    )
      node.value = value;
    else document.set(name, document.createNode(value, { flow: isSeq(node) && node.flow === true }));
  } else document.set(name, document.createNode(value));
  const yaml = printed(document);
  // An empty block still needs its line, or the pair stops being one.
  return `${parts.opener}${yaml}${parts.closer}${parts.rest}`;
};

/** The text with the frontmatter's scalars at `edits`' paths (`["from", 0, "id"]`) set to their
 * values, and everything else as written: comments, style, key order, the body. `undefined` without
 * a frontmatter block, or when it is not YAML or a path does not lead to a scalar. */
export const writeFrontmatterScalars = (
  text: string,
  edits: readonly { readonly path: readonly (string | number)[]; readonly value: string }[],
): string | undefined => {
  const parts = partsOf(text);
  if (parts === undefined) return undefined;
  const document = documentOf(parts.yaml);
  if (document === undefined) return undefined;
  for (const edit of edits) {
    const node = document.getIn(edit.path, true);
    if (!isScalar(node)) return undefined;
    node.value = edit.value;
  }
  return `${parts.opener}${printed(document)}${parts.closer}${parts.rest}`;
};

/** A whole YAML document (a workflow template) with the scalars at `edits`' paths set to their
 * values, and everything else as written: comments, flow or block style, key order. `undefined`
 * when the text is not YAML or a path does not lead to a scalar: nothing is changed by guessing. */
export const writeYamlScalars = (
  text: string,
  edits: readonly { readonly path: readonly (string | number)[]; readonly value: string }[],
): string | undefined => {
  const document = parseDocument(text);
  if (document.errors.length > 0) return undefined;
  for (const edit of edits) {
    const node = document.getIn(edit.path, true);
    if (!isScalar(node)) return undefined;
    node.value = edit.value;
  }
  return document.toString();
};

/** A whole YAML document with one top-level key set to `value`, or removed when `value` is
 * `undefined` — a new key goes first, where a reader sees it. `undefined` when the text is not a
 * YAML mapping. What turns a workflow template on and off (`enabled: false`). */
export const writeYamlKey = (text: string, name: string, value: unknown): string | undefined => {
  const document = parseDocument(text);
  if (document.errors.length > 0 || !isMap(document.contents)) return undefined;
  if (value === undefined) document.delete(name);
  else if (document.has(name)) document.set(name, value);
  else {
    const pair = document.createPair(name, value);
    // The file's opening comment stays at the top, above the new key.
    const first = document.contents.items[0]?.key;
    if (isScalar(first) && first.commentBefore !== undefined && first.commentBefore !== null) {
      if (isScalar(pair.key)) pair.key.commentBefore = first.commentBefore;
      first.commentBefore = undefined;
    }
    // A pair made for the document is one of its pairs once added; the parsed type does not know.
    document.contents.items.unshift(pair as (typeof document.contents.items)[number]);
  }
  return document.toString();
};

/** The text with its body replaced; the frontmatter is kept as written. A file without
 * frontmatter gets an empty block. The body keeps the separator the file had (a line break, or a
 * blank line) and ends with a line break; the body's own leading line breaks are not kept, as the
 * file is read without them — so writing what was read gives the same text back. */
export const writeBody = (text: string, body: string): string => {
  const parts = partsOf(text) ?? { opener: "---\n", yaml: "", closer: "\n---", rest: "" };
  const breaks = (/^(?:\r?\n)*/.exec(parts.rest)?.[0] ?? "").match(/\r?\n/g) ?? [];
  const newline = breaks[0] ?? "\n";
  const separator = breaks.length >= 2 ? `${newline}${newline}` : newline;
  const content = body.replace(/^(?:\r?\n)+/, "");
  const rest = content === "" ? "\n" : `${separator}${content}${content.endsWith("\n") ? "" : "\n"}`;
  return `${parts.opener}${parts.yaml}${parts.closer}${rest}`;
};

/** One thing the specs say is wrong with a file, where it is: offsets into the whole text. */
export type FieldProblem = {
  readonly from: number;
  readonly to: number;
  readonly message: string;
  /** `info` for a key the kind does not read: tolerated (a file may carry notes for another
   * tool), so worth a mark but not a warning. */
  readonly level: "warning" | "info";
};

const scalarText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/** What the specs can tell about a file without its kind's parser: YAML that does not parse,
 * keys no spec names, values outside a closed set, and required keys that are missing. The
 * parser stays the authority (cross-field rules, references); this is for underlining as you
 * type. */
export const fieldProblems = (text: string, specs: readonly FieldSpec[]): readonly FieldProblem[] => {
  const parts = partsOf(text);
  if (parts === undefined) return [];
  const base = parts.opener.length;
  const document = parseDocument(parts.yaml);
  if (document.errors.length > 0)
    return document.errors.map((error) => ({
      from: base + error.pos[0],
      to: base + Math.max(error.pos[1], error.pos[0] + 1),
      message: error.message.split("\n")[0] ?? error.message,
      level: "warning" as const,
    }));
  const contents = document.contents;
  const blockEnd = { from: base, to: base + parts.yaml.length };
  if (contents !== null && !isMap(contents))
    return [
      { ...blockEnd, message: "the frontmatter must be a set of `key: value` fields", level: "warning" },
    ];
  const byName = new Map(specs.filter((spec) => spec.input.kind !== "body").map((spec) => [spec.name, spec]));
  const problems: FieldProblem[] = [];
  const seen = new Set<string>();
  for (const pair of contents?.items ?? []) {
    const key = isScalar(pair.key) ? String(pair.key.value) : undefined;
    const keyRange = isScalar(pair.key) ? pair.key.range : undefined;
    const at = (
      range: readonly [number, number, number] | null | undefined,
    ): { readonly from: number; readonly to: number } =>
      range ? { from: base + range[0], to: base + Math.max(range[1], range[0] + 1) } : blockEnd;
    if (key === undefined) continue;
    seen.add(key);
    const spec = byName.get(key);
    if (spec === undefined) {
      problems.push({ ...at(keyRange), message: `${key}: not a field Corvi reads here`, level: "info" });
      continue;
    }
    const choices = fieldChoices(spec.input);
    if (choices === undefined) continue;
    const node = pair.value;
    const warn = (range: Parameters<typeof at>[0], message: string): void => {
      problems.push({ ...at(range), message: `${key}: ${message}`, level: "warning" });
    };
    const nodeRange = isScalar(node) || isSeq(node) || isMap(node) ? node.range : keyRange;
    if (isScalar(node) && node.value === null) continue;
    if (spec.input.kind === "choices") {
      if (!isSeq(node)) {
        warn(nodeRange, `a list of ${choices.join(", ")}`);
        continue;
      }
      for (const item of node.items) {
        if (!isScalar(item))
          warn(isSeq(item) || isMap(item) ? item.range : nodeRange, `each one of ${choices.join(", ")}`);
        else if (!choices.includes(scalarText(item.value)))
          warn(item.range, `${scalarText(item.value)} is not one of ${choices.join(", ")}`);
      }
      continue;
    }
    if (!isScalar(node)) {
      warn(nodeRange, `one of ${choices.join(", ")}`);
      continue;
    }
    if (spec.input.kind === "toggle") {
      // The parsers take a YAML boolean, not the word: `"true"` in quotes is text.
      if (typeof node.value !== "boolean") warn(node.range, `true or false, unquoted`);
      continue;
    }
    // A closed set's `true` and `false` are the YAML booleans too (`notify: true`), not the quoted words.
    if (typeof node.value === "string" && BOOLEAN_WORDS.includes(node.value) && choices.includes(node.value))
      warn(node.range, `${node.value}, unquoted`);
    else if (!choices.includes(scalarText(node.value)))
      warn(node.range, `${scalarText(node.value)} is not one of ${choices.join(", ")}`);
  }
  for (const spec of specs)
    if (spec.required && spec.input.kind !== "body" && !seen.has(spec.name))
      problems.push({
        from: 0,
        to: Math.min(3, text.length),
        message: `${spec.name}: required`,
        level: "warning",
      });
  return problems;
};
