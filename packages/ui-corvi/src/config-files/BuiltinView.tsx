/** A shipped file, opened in the Configuration view: read where it ships, never edited. Its text
 * is shown read-only, with "Copy to" each workspace: the copy is the workspace's own file, which
 * shadows the built-in. */
import type { JSX } from "react";

import { CONFIG_FILE_LABELS } from "@corvi/contracts/config-files";
import { PageChrome } from "../app-root/ui/PageChrome.tsx";
import { documentKey } from "../app-root/remember.ts";
import { CodeEditor } from "../editor/client/CodeEditor.tsx";
import { isMarkdownDocument, languageForFile } from "../editor/client/languages.ts";
import { MarkdownDocument, MarkdownModeSwitch, useMarkdownMode } from "../editor/client/MarkdownDocument.tsx";
import { ProfileImage } from "../terminals/ContainerProfileUse.tsx";
import type { ConfigEditorFile, ConfigPlace } from "./configFiles.ts";

const ignore = (): void => undefined;

export function BuiltinView({
  file,
  workspaces,
  onCopy,
  onOpenPath,
  hiddenBy,
  back,
}: {
  readonly file: ConfigEditorFile;
  /** The places a copy can go. */
  readonly workspaces: readonly ConfigPlace[];
  readonly onCopy: (to: ConfigPlace) => void;
  /** Open another shipped file: where a link in this one leads. */
  readonly onOpenPath: (path: string) => void;
  /** The workspace files that hide it, each opened by its link. */
  readonly hiddenBy: readonly { readonly label: string; readonly onOpen: () => void }[];
  /** The file it was opened from (a template whose block points to it). */
  readonly back: { readonly label: string; readonly onBack: () => void } | undefined;
}): JSX.Element {
  const mode = useMarkdownMode();
  const document = isMarkdownDocument(file.path);
  const what = file.type === undefined ? "file" : CONFIG_FILE_LABELS[file.type];
  return (
    <>
      <PageChrome title={file.label ?? file.id} className="editor-chrome">
        <span className="spacer" />
        {document && <MarkdownModeSwitch {...mode} />}
        {back && (
          <button type="button" onClick={back.onBack}>
            Back to {back.label}
          </button>
        )}
        {workspaces.map((place) => (
          <button key={place.id} onClick={() => onCopy(place)}>
            Copy to {place.label}
          </button>
        ))}
      </PageChrome>
      <p className="hint">
        <code>{file.key}</code> — a {what} shipped with Corvi, read-only. Copy it to a workspace to change it
        {file.enabled === false ? " or turn it on" : ""}: the copy is used in its place.
      </p>
      {file.type === "container" && <ProfileImage client={file.place.client} profileKey={file.key} />}
      {hiddenBy.length > 0 && (
        <p className="hint builtin-hidden">
          Hidden by{" "}
          {hiddenBy.map((one, index) => (
            <span key={one.label}>
              {index > 0 && ", "}
              <button type="button" className="link" onClick={one.onOpen}>
                {one.label}
              </button>
            </span>
          ))}
          : there, that file is read instead.
        </p>
      )}
      <div className="file-editor-body">
        {document ? (
          <MarkdownDocument
            {...mode}
            readOnly
            value={file.text}
            onChange={ignore}
            remember={documentKey("config-file", `builtin/${file.path}`)}
            files={{ from: file.path, onOpen: onOpenPath }}
          />
        ) : (
          <CodeEditor
            fill
            readOnly
            language={languageForFile(file.path)}
            value={file.text}
            onChange={ignore}
            remember={documentKey("config-file", `builtin/${file.path}`)}
          />
        )}
      </div>
    </>
  );
}
