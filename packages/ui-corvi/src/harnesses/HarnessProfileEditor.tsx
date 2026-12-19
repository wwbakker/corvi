/** One harness profile file being edited: the Markdown source, its field documentation, and the resolved
 * environment for a change beside it. */
import { type JSX } from "react";
import { harnessProfileFields } from "@corvi/agents/fields";

import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";
import { HarnessProfileDocs } from "./HarnessProfileDocs.tsx";
import { useHarnessCatalogFields } from "./catalogFields.ts";

export function HarnessProfileEditor({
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
  const fields = useHarnessCatalogFields(harnessProfileFields);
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
      documentName="harness"
      placeholder="YAML frontmatter for the environment (label, harness, basedOnHarnessProfile, model, effort, instructions, sections), the body for notes."
      docsKey="corvi:harnesses-docs"
      Docs={HarnessProfileDocs}
      fields={fields}
    />
  );
}
