/** One harness profile file being edited: the Markdown source, its field documentation, and the resolved
 * environment for a change beside it. */
import { type JSX } from "react";
import { harnessProfileFields } from "@corvi/agents/fields";

import { FileEditor } from "../app-root/ui/FileEditor.tsx";
import type { ConfigEditorProps } from "../config-files/editors.tsx";
import { HarnessProfileDocs } from "./HarnessProfileDocs.tsx";
import { useHarnessCatalogFields } from "./catalogFields.ts";

export function HarnessProfileEditor(props: ConfigEditorProps): JSX.Element {
  const fields = useHarnessCatalogFields(harnessProfileFields);
  return (
    <FileEditor
      {...props}
      documentName="harness"
      placeholder="YAML frontmatter for the environment (label, harness, basedOnHarnessProfile, model, effort, instructions, sections), the body for notes."
      docsKey="corvi:harnesses-docs"
      Docs={HarnessProfileDocs}
      fields={fields}
    />
  );
}
