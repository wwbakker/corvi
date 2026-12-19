/** A script or a prompt file being edited, in the shared file editor: the Markdown source, its
 * type's field documentation beside it, and the page's save. Each type has its own fields: the form
 * and the panel show only those. */
import { type JSX } from "react";
import { promptFields, scriptFields } from "@corvi/scripts-and-prompts/fields";
import type { FieldSpec } from "@corvi/markdown/fields";

import { FieldDocs } from "../app-root/ui/FieldDocs.tsx";
import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";

type EditorProps = {
  file: EditorFile;
  draft: string;
  notice: string | null;
  onDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: () => void;
  pathShown?: boolean;
};

/** What differs between the two editors. */
type Kind = {
  readonly name: "script" | "prompt";
  readonly fields: readonly FieldSpec[];
  readonly placeholder: string;
};

const SCRIPT: Kind = {
  name: "script",
  fields: scriptFields,
  placeholder:
    "YAML frontmatter for where it runs (label, target, notify, …), the body for the shell command.",
};

const PROMPT: Kind = {
  name: "prompt",
  fields: promptFields,
  placeholder:
    "YAML frontmatter for where it goes (label, target, submit, …), the body for what the agent is sent.",
};

type DocsProps = { highlight?: string };

const docsFor = (kind: Kind) =>
  function KindDocs({ highlight }: DocsProps): JSX.Element {
    return (
      <FieldDocs
        docs={kind.fields}
        title={`The ${kind.name} file`}
        ariaLabel={`${kind.name} file documentation`}
        highlight={highlight}
      />
    );
  };

const SCRIPT_DOCS = docsFor(SCRIPT);
const PROMPT_DOCS = docsFor(PROMPT);

function KindEditor({
  kind,
  Docs,
  onDelete,
  ...props
}: EditorProps & { kind: Kind; Docs: (props: DocsProps) => JSX.Element }): JSX.Element {
  return (
    <FileEditor
      {...props}
      {...(onDelete === undefined ? {} : { onDelete })}
      documentName={kind.name}
      placeholder={kind.placeholder}
      docsKey={`corvi:${kind.name}-docs`}
      Docs={Docs}
      fields={kind.fields}
    />
  );
}

export function ScriptEditor(props: EditorProps): JSX.Element {
  return <KindEditor {...props} kind={SCRIPT} Docs={SCRIPT_DOCS} />;
}

export function PromptEditor(props: EditorProps): JSX.Element {
  return <KindEditor {...props} kind={PROMPT} Docs={PROMPT_DOCS} />;
}
