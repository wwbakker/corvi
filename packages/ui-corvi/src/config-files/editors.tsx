/** The editor registry: which editor opens a file, by its type (`@corvi/contracts/config-files`).
 * Every screen that shows configuration files opens them through it — the Configuration view and a
 * change's Files tab for its checkouts' `.corvi/` — so a kind looks the same wherever it is opened.
 * A file of no type opens as text.
 *
 * Each editor edits a draft the host holds and saves: the host reads the file, writes it back
 * against the revision it read, and asks before deleting it. The kinds' own editors bring their
 * form, their field documentation and the switch to the raw text. */
import { type ComponentType, type JSX } from "react";

import { workflowStepFields } from "@corvi/change-workflow/fields";
import type { ConfigFileType } from "@corvi/contracts/config-files";
import { PromptEditor, ScriptEditor } from "../scripts-and-prompts/editors.tsx";
import { FieldDocs } from "../app-root/ui/FieldDocs.tsx";
import { EditorChrome } from "../app-root/ui/EditorChrome.tsx";
import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";
import { documentKey } from "../app-root/remember.ts";
import { CodeEditor } from "../editor/client/CodeEditor.tsx";
import { languageForFile } from "../editor/client/languages.ts";
import { HarnessProfileEditor } from "../harnesses/HarnessProfileEditor.tsx";
import { ProfileEditor } from "../subagents/ProfileEditor.tsx";
import { TemplateEditor } from "../workflow/TemplateEditor.tsx";
import type { ConfigEditorFile } from "./configFiles.ts";

/** What every editor is given: the file, the draft and the host's save, cancel and delete. A
 * template editor can also open another file (one a block points to), and go back to this one. */
export type ConfigEditorProps = {
  readonly file: ConfigEditorFile;
  readonly draft: string;
  readonly notice: string | null;
  readonly onDraft: (text: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  /** Absent where the host deletes the file itself. */
  readonly onDelete?: () => void;
  readonly onOpen: (file: ConfigEditorFile) => void;
  readonly back: { readonly label: string; readonly onBack: () => void } | undefined;
};

function StepDocs({ highlight }: { highlight?: string; file: EditorFile; draft: string }): JSX.Element {
  return (
    <FieldDocs
      docs={workflowStepFields}
      title="The workflow step file"
      ariaLabel="workflow step file documentation"
      highlight={highlight}
    />
  );
}

function StepEditor(props: ConfigEditorProps): JSX.Element {
  return (
    <FileEditor
      {...props}
      documentName="workflow-step"
      placeholder="YAML frontmatter (label, kind, halt, phase, outcomes), then the step's instructions."
      docsKey="corvi:workflow-steps-docs"
      Docs={StepDocs}
      fields={workflowStepFields}
    />
  );
}

/** Any other file: its text, in the language its name says. */
export function TextEditor({
  file,
  draft,
  notice,
  onDraft,
  onSave,
  onCancel,
  onDelete,
}: ConfigEditorProps): JSX.Element {
  return (
    <>
      <EditorChrome
        title={file.path.slice(file.path.lastIndexOf("/") + 1)}
        notice={notice}
        onCancel={onCancel}
        onSave={onSave}
        {...(onDelete === undefined ? {} : { onDelete })}
      />
      <p className="hint">
        <code>{file.path}</code>
      </p>
      <div className="file-editor-body">
        <CodeEditor
          fill
          language={languageForFile(file.path)}
          value={draft}
          onChange={onDraft}
          remember={documentKey("config-file", file.path)}
        />
      </div>
    </>
  );
}

const EDITORS: Readonly<Record<ConfigFileType, ComponentType<ConfigEditorProps>>> = {
  script: ScriptEditor,
  prompt: PromptEditor,
  subagent: ProfileEditor,
  harness: HarnessProfileEditor,
  step: StepEditor,
  workflow: TemplateEditor,
};

/** The editor a file opens in: its type's, or text. */
export const editorFor = (type: ConfigFileType | undefined): ComponentType<ConfigEditorProps> =>
  type === undefined ? TextEditor : EDITORS[type];
