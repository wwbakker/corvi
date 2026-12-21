/** A file kind's fields as a form: one control per field spec (`@corvi/markdown/fields`), each
 * writing its field into the same file text the Text view edits. A change rewrites only that
 * field — comments, key order, keys the kind does not know and the body stay as written — so the
 * two views can be switched between at any time.
 *
 * A toggle set to its default, or a field emptied (a choice's default entry), removes the key: the
 * file says only what differs. A choice picked by name is written, even when it names the default. When the frontmatter is not YAML there is no field to change without guessing at the
 * rest, and the form steps aside for the Text view. */
import { type JSX, useEffect, useState } from "react";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import {
  frontmatterRange,
  writeBody,
  writeField,
  type FieldInput,
  type FieldSpec,
} from "@corvi/markdown/fields";

import { MarkdownEditor } from "../../editor/client/CodeEditor.tsx";

type Fields = Readonly<Record<string, unknown>>;

/** The file read for the form: its fields and body, or why the form cannot show it. */
const readFile = (
  text: string,
): { readonly fields: Fields; readonly body: string } | { readonly problem: string } => {
  if (frontmatterRange(text) === undefined) {
    // A file that opens a block it never closes is a broken frontmatter, not a body: a field
    // written into it would stack a second block on top of the first.
    if (/^---[ \t]*\r?(\n|$)/.test(text)) return { problem: "The frontmatter block is not closed with ---." };
    return { fields: {}, body: text.trim() };
  }
  const split = splitFrontmatter(text);
  if (split === undefined) return { problem: "The frontmatter is not valid YAML." };
  if (split.fields === null || split.fields === undefined) return { fields: {}, body: split.body };
  if (typeof split.fields !== "object" || Array.isArray(split.fields))
    return { problem: "The frontmatter is not a set of `key: value` fields." };
  return { fields: split.fields as Fields, body: split.body };
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : String(item))) : [];

const textOf = (value: unknown): string =>
  value === undefined || value === null ? "" : typeof value === "string" ? value : String(value);

/** What a picked choice writes: nothing for the default, and `true` or `false` as the YAML booleans
 * a hand-written file has (`notify: true`), not as quoted strings. */
const choiceValue = (picked: string): unknown =>
  picked === "" ? undefined : picked === "true" ? true : picked === "false" ? false : picked;

/** A list of free strings, one row each. */
function ListRows({
  name,
  values,
  placeholder,
  onChange,
  onFocus,
}: {
  name: string;
  values: readonly string[];
  placeholder: string;
  onChange: (values: readonly string[]) => void;
  onFocus: () => void;
}): JSX.Element {
  return (
    <div className="list-rows">
      {values.map((value, index) => (
        <div className="row" key={index}>
          <input
            aria-label={`${name} ${index + 1}`}
            value={value}
            placeholder={placeholder}
            onFocus={onFocus}
            onChange={(e) => onChange(values.map((one, at) => (at === index ? e.target.value : one)))}
          />
          <button
            type="button"
            className="remove"
            title="remove"
            aria-label={`remove ${name} ${index + 1}`}
            onClick={() => onChange(values.filter((_, at) => at !== index))}
          >
            ×
          </button>
        </div>
      ))}
      <button type="button" className="add" onFocus={onFocus} onClick={() => onChange([...values, ""])}>
        + add
      </button>
    </div>
  );
}

type Section = {
  readonly mode?: string;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
};

const sectionOf = (value: unknown): Section => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return { include: [], exclude: [] };
  const record = value as Record<string, unknown>;
  return {
    ...(typeof record["mode"] === "string" ? { mode: record["mode"] } : {}),
    include: strings(record["include"]),
    exclude: strings(record["exclude"]),
  };
};

/** A section's YAML value, saying only what is set; nothing set removes the key. A row just
 * added is kept while it is empty, or "+ add" would undo itself. */
const sectionValue = (section: Section): unknown => {
  const { include, exclude } = section;
  if (section.mode === undefined && include.length === 0 && exclude.length === 0) return undefined;
  return {
    ...(section.mode === undefined ? {} : { mode: section.mode }),
    ...(include.length === 0 ? {} : { include }),
    ...(exclude.length === 0 ? {} : { exclude }),
  };
};

/** One field's control. `onValue(undefined)` removes the key. */
function Control({
  spec,
  input,
  value,
  followed,
  onValue,
  onFocus,
}: {
  spec: FieldSpec;
  input: Exclude<FieldInput, { kind: "body" }>;
  value: unknown;
  /** The value of the field a toggle follows while it is absent itself. */
  followed: unknown;
  onValue: (value: unknown) => void;
  onFocus: () => void;
}): JSX.Element {
  const id = `field-${spec.name}`;
  switch (input.kind) {
    case "text":
      return input.multiline ? (
        <textarea
          id={id}
          rows={4}
          value={textOf(value)}
          placeholder={spec.defaultValue ?? input.note}
          onFocus={onFocus}
          onChange={(e) => onValue(e.target.value === "" ? undefined : e.target.value)}
        />
      ) : (
        <input
          id={id}
          value={textOf(value)}
          placeholder={spec.defaultValue ?? input.note}
          onFocus={onFocus}
          onChange={(e) => onValue(e.target.value === "" ? undefined : e.target.value)}
        />
      );
    case "toggle": {
      const fallback = input.follows === undefined ? spec.defaultValue === "true" : followed === true;
      const checked = typeof value === "boolean" ? value : fallback;
      return (
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onFocus={onFocus}
          // The default is what an absent key means: only a value that differs is written.
          onChange={(e) => onValue(e.target.checked === fallback ? undefined : e.target.checked)}
        />
      );
    }
    case "choice": {
      const current = textOf(value);
      const known = input.choices.includes(current) || current === "";
      return (
        <select
          id={id}
          value={current}
          onFocus={onFocus}
          onChange={(e) => onValue(choiceValue(e.target.value))}
        >
          <option value="">
            {spec.defaultValue === undefined ? "(none)" : `Default (${spec.defaultValue})`}
          </option>
          {!known && <option value={current}>{current} (not a known value)</option>}
          {input.choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      );
    }
    case "choices": {
      const chosen = strings(value);
      return (
        <div className="choices" role="group" aria-labelledby={`${id}-name`}>
          {input.choices.map((choice) => (
            <label key={choice} className="check">
              <input
                type="checkbox"
                checked={chosen.includes(choice)}
                onFocus={onFocus}
                onChange={(e) => {
                  // Kept in the vocabulary's order, whatever order they were ticked in.
                  const next = input.choices.filter((one) =>
                    one === choice ? e.target.checked : chosen.includes(one),
                  );
                  onValue(next.length === 0 ? undefined : next);
                }}
              />
              {choice}
            </label>
          ))}
        </div>
      );
    }
    case "list": {
      // Items a row of text cannot hold (a mount's fields) are shown, and left to the Text view:
      // writing them back as strings would lose them.
      const items = Array.isArray(value) ? value : [];
      if (input.of === "object" || items.some((item) => typeof item === "object" && item !== null))
        return (
          <div className="field-list-text">
            {items.length > 0 && (
              <pre aria-label={spec.name}>{items.map((item) => JSON.stringify(item)).join("\n")}</pre>
            )}
            <p className="hint">Edited in the Text view: {input.note}</p>
          </div>
        );
      const asNumber = (text: string): string | number =>
        input.of === "number" && /^\d+$/.test(text.trim()) ? Number(text.trim()) : text;
      return (
        <ListRows
          name={spec.name}
          values={strings(value)}
          placeholder={input.note}
          onFocus={onFocus}
          onChange={(values) => onValue(values.length === 0 ? undefined : values.map(asNumber))}
        />
      );
    }
    case "section": {
      const section = sectionOf(value);
      return (
        <div className="section">
          <label>
            <span>mode</span>
            <select
              aria-label={`${spec.name} mode`}
              value={section.mode ?? ""}
              onFocus={onFocus}
              onChange={(e) =>
                onValue(
                  sectionValue({ ...section, mode: e.target.value === "" ? undefined : e.target.value }),
                )
              }
            >
              <option value="">inherit</option>
              {input.modes.map((mode) => (
                <option key={mode} value={mode}>
                  {mode}
                </option>
              ))}
            </select>
          </label>
          <span className="label">include</span>
          <ListRows
            name={`${spec.name} include`}
            values={section.include}
            placeholder="a name"
            onFocus={onFocus}
            onChange={(include) => onValue(sectionValue({ ...section, include }))}
          />
          <span className="label">exclude</span>
          <ListRows
            name={`${spec.name} exclude`}
            values={section.exclude}
            placeholder="a name"
            onFocus={onFocus}
            onChange={(exclude) => onValue(sectionValue({ ...section, exclude }))}
          />
        </div>
      );
    }
  }
}

export function FieldForm({
  specs,
  text,
  onText,
  onField,
}: {
  specs: readonly FieldSpec[];
  /** The file as written so far: the same draft the Text view edits. */
  text: string;
  onText: (text: string) => void;
  /** The field being edited, for the documentation panel to light. */
  onField?: (name: string) => void;
}): JSX.Element {
  const read = readFile(text);
  // The body editor keeps what is typed: the file's body is read trimmed, and handing that back
  // would eat a trailing space or line break as it is typed. An outside change still lands.
  const [body, setBody] = useState(() => ("body" in read ? read.body : ""));
  const readBody = "body" in read ? read.body : undefined;
  useEffect(() => {
    if (readBody !== undefined && readBody !== body.trim()) setBody(readBody);
  }, [readBody]);

  if ("problem" in read) {
    return (
      <div className="field-form">
        <p className="hint">{read.problem} Switch to Text to fix it; the form comes back when it reads.</p>
      </div>
    );
  }
  const set = (name: string, value: unknown): void => {
    const next = writeField(text, name, value);
    if (next !== undefined) onText(next);
  };
  return (
    <div className="field-form">
      {specs.map((spec) => {
        const focus = (): void => onField?.(spec.name);
        const heading = (
          <span className="name" id={`field-${spec.name}-name`}>
            <code>{spec.name}</code>
            <span className="summary">
              {spec.required ? "required" : spec.defaultValue ? `default: ${spec.defaultValue}` : ""}
            </span>
          </span>
        );
        if (spec.input.kind === "body") {
          return (
            <div className="form-field body" key={spec.name}>
              {heading}
              <small>{spec.about}</small>
              <MarkdownEditor
                rows={12}
                value={body}
                onCaret={focus}
                onChange={(value) => {
                  setBody(value);
                  onField?.(spec.name);
                  onText(writeBody(text, value));
                }}
              />
            </div>
          );
        }
        const input = spec.input;
        return (
          <div className={`form-field ${input.kind}`} key={spec.name}>
            {input.kind === "text" || input.kind === "choice" || input.kind === "toggle" ? (
              <label htmlFor={`field-${spec.name}`}>{heading}</label>
            ) : (
              heading
            )}
            <Control
              spec={spec}
              input={input}
              value={read.fields[spec.name]}
              followed={
                input.kind === "toggle" && input.follows !== undefined
                  ? read.fields[input.follows]
                  : undefined
              }
              onFocus={focus}
              onValue={(value) => set(spec.name, value)}
            />
            <small>{spec.about}</small>
          </div>
        );
      })}
    </div>
  );
}
