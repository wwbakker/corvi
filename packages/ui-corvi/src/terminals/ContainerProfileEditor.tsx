/** A container profile file being edited, in the shared file editor: the Markdown source, the
 * file's field documentation beside it, and the page's save. The body is the Containerfile. */
import { type JSX } from "react";
import { containerProfileFields, parseContainerProfileFile } from "@corvi/terminals/container-profiles";

import { FieldDocs } from "../app-root/ui/FieldDocs.tsx";
import { FileEditor } from "../app-root/ui/FileEditor.tsx";
import type { ConfigEditorProps } from "../config-files/editors.tsx";
import { ContainerVariables, ProfileImage } from "./ContainerProfileUse.tsx";

function ContainerProfileDocs({ highlight }: { highlight?: string }): JSX.Element {
  return (
    <FieldDocs
      docs={containerProfileFields}
      title="The container profile file"
      ariaLabel="container profile file documentation"
      highlight={highlight}
    />
  );
}

export function ContainerProfileEditor(props: ConfigEditorProps): JSX.Element {
  const { place, key } = props.file;
  const parsed = parseContainerProfileFile(props.draft, place.source);
  return (
    <FileEditor
      {...props}
      documentName="container profile"
      placeholder="YAML frontmatter for what the container gets (label, image, ports, env, …), the body for its Containerfile."
      docsKey="corvi:container-profile-docs"
      Docs={ContainerProfileDocs}
      fields={containerProfileFields}
      extras={
        <>
          {place.workspace !== undefined && "profile" in parsed && (
            <ContainerVariables
              client={place.client}
              workspace={place.workspace}
              names={parsed.profile.env}
            />
          )}
          {"profile" in parsed && "containerfile" in parsed.profile.from && (
            <ProfileImage client={place.client} profileKey={key} />
          )}
        </>
      }
    />
  );
}
