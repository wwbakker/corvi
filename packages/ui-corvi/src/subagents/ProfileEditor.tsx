/** One profile file being edited, in the shared file editor: the Markdown source, the profile
 * field documentation beside it, and the page's save. */
import { type JSX } from "react";
import { subagentProfileFields } from "@corvi/agents/fields";

import { FileEditor } from "../app-root/ui/FileEditor.tsx";
import type { ConfigEditorProps } from "../config-files/editors.tsx";
import { ProfileDocs } from "./ProfileDocs.tsx";
import { useHarnessCatalogFields } from "../harnesses/catalogFields.ts";

export function ProfileEditor(props: ConfigEditorProps): JSX.Element {
  const fields = useHarnessCatalogFields(subagentProfileFields);
  return (
    <FileEditor
      {...props}
      documentName="profile"
      placeholder="YAML frontmatter for the settings (label, harness, model, …), the body for the initial prompt."
      docsKey="corvi:subagents-docs"
      Docs={ProfileDocs}
      fields={fields}
    />
  );
}
