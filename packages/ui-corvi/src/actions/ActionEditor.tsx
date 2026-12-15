/** One action file being edited, in the shared file editor: the Markdown source, the action field
 * documentation beside it, and the page's save. */
import { type JSX } from "react";
import { actionFields } from "@corvi/actions/fields";
import { ACTION_FILE_KINDS, isActionFileType, typeOf } from "@corvi/contracts/config-files";

import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";
import { ActionDocs } from "./ActionDocs.tsx";

/** A script's or a prompt's extension is its kind: the form offers only that one, and the source
 * editor warns of another. */
const formFieldsOf = (path: string): typeof actionFields => {
  const type = typeOf(path);
  if (type === undefined || !isActionFileType(type)) return actionFields;
  const kind = ACTION_FILE_KINDS[type];
  return actionFields.map((field) =>
    field.name === "kind" ? { ...field, input: { kind: "choice", choices: [kind] } } : field,
  );
};

export function ActionEditor({
  file,
  draft,
  notice,
  onDraft,
  onSave,
  onCancel,
  onDelete,
}: {
  file: EditorFile;
  draft: string;
  notice: string | null;
  onDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: () => void;
}): JSX.Element {
  return (
    <FileEditor
      file={file}
      draft={draft}
      notice={notice}
      onDraft={onDraft}
      onSave={onSave}
      onCancel={onCancel}
      {...(onDelete === undefined ? {} : { onDelete })}
      documentName="action"
      placeholder="YAML frontmatter for the delivery (label, kind, target, …), the body for what it says or runs."
      docsKey="corvi:actions-docs"
      Docs={ActionDocs}
      fields={formFieldsOf(file.path)}
    />
  );
}
