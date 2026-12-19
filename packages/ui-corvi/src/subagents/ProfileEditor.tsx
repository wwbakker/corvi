/** One profile file being edited, in the shared file editor: the Markdown source, the profile
 * field documentation beside it, and the page's save. */
import { type JSX } from "react";
import { subagentProfileFields } from "@corvi/agents/fields";

import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";
import { ProfileDocs } from "./ProfileDocs.tsx";
import { useHarnessCatalogFields } from "../harnesses/catalogFields.ts";

export function ProfileEditor({
  file,
  draft,
  notice,
  onDraft,
  onSave,
  onCancel,
  onDelete,
  pathShown = false,
}: {
  file: EditorFile;
  draft: string;
  notice: string | null;
  onDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: () => void;
  pathShown?: boolean;
}): JSX.Element {
  const fields = useHarnessCatalogFields(subagentProfileFields);
  return (
    <FileEditor
      file={file}
      draft={draft}
      notice={notice}
      onDraft={onDraft}
      onSave={onSave}
      onCancel={onCancel}
      {...(onDelete === undefined ? {} : { onDelete })}
      pathShown={pathShown}
      documentName="profile"
      placeholder="YAML frontmatter for the settings (label, harness, model, …), the body for the initial prompt."
      docsKey="corvi:subagents-docs"
      Docs={ProfileDocs}
      fields={fields}
    />
  );
}
