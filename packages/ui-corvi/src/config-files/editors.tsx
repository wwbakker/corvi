/** The editor registry: which editor opens a file, by its type (`@corvi/contracts/config-files`).
 * Every screen that shows configuration files opens them through it — the Configuration view and a
 * change's Files tab for its checkouts' `.corvi/` and `docs/` — so a kind looks the same wherever it is opened.
 * A file of no type opens as text.
 *
 * Each editor edits a draft the host holds and saves: the host reads the file, writes it back
 * against the revision it read, and asks before deleting it. The kinds' own editors bring their
 * form, their field documentation and the switch to the raw text. */
import { type ComponentType, type JSX } from "react";

import { readSkillMarkdown, SKILL_FILE, skillFields } from "@corvi/agents/skills";
import { workflowStepFields } from "@corvi/change-workflow/fields";
import type { ConfigFileType } from "@corvi/contracts/config-files";
import { PromptEditor, ScriptEditor } from "../scripts-and-prompts/editors.tsx";
import { FieldDocs } from "../app-root/ui/FieldDocs.tsx";
import { EditorChrome, type WayBack } from "../app-root/ui/EditorChrome.tsx";
import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";
import { documentKey } from "../app-root/remember.ts";
import { CodeEditor } from "../editor/client/CodeEditor.tsx";
import { isMarkdownDocument, languageForFile } from "../editor/client/languages.ts";
import { MarkdownDocument, MarkdownModeSwitch, useMarkdownMode } from "../editor/client/MarkdownDocument.tsx";
import { HarnessProfileEditor } from "../harnesses/HarnessProfileEditor.tsx";
import { ContainerProfileEditor } from "../terminals/ContainerProfileEditor.tsx";
import { ProfileEditor } from "../subagents/ProfileEditor.tsx";
import { TemplateEditor } from "../workflow/TemplateEditor.tsx";
import { PrinciplesEditor } from "../principles/PrinciplesEditor.tsx";
import type { ConfigEditorFile } from "./configFiles.ts";

/** What every editor is given: the file, the draft and the host's save, cancel and delete. A
 * template editor can also open another file (one a block points to), and go back to this one. */
export type ConfigEditorProps = {
  readonly file: ConfigEditorFile;
  readonly draft: string;
  readonly notice: string | null;
  /** A save is on its way. Absent where the host saves as it is typed (the Files tab). */
  readonly saving?: boolean;
  readonly onDraft: (text: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  /** Absent where the host deletes the file itself. */
  readonly onDelete?: () => void;
  readonly onOpen: (file: ConfigEditorFile) => void;
  /** Open the file at a path of the same place: where a link in the document leads. */
  readonly onOpenPath: (path: string) => void;
  readonly back: WayBack | undefined;
  /** The host shows the file's path already (the Files tab's heading): the editor does not repeat it. */
  readonly pathShown?: boolean;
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

function SkillDocs({ highlight }: { highlight?: string; file: EditorFile; draft: string }): JSX.Element {
  return (
    <FieldDocs
      docs={skillFields}
      title="The skill's SKILL.md"
      ariaLabel="skill file documentation"
      highlight={highlight}
    />
  );
}

/** A skill's `SKILL.md`: its fields, documented and in a form, and what is wrong with it said while
 * it is edited, by the reader discovery uses — a `name` that is not the folder's among it. */
function SkillEditor(props: ConfigEditorProps): JSX.Element {
  const folder = props.file.path.split("/").slice(-2, -1)[0] ?? "";
  const read = readSkillMarkdown(props.draft, folder);
  const problems = "problems" in read ? read.problems : [];
  return (
    <FileEditor
      {...props}
      file={{ ...props.file, problems }}
      documentName="skill"
      placeholder="YAML frontmatter (name, description), then what the agent does when it uses the skill."
      docsKey="corvi:skill-docs"
      Docs={SkillDocs}
      fields={skillFields}
    />
  );
}

/** Any other file: its text, in the language its name says, and a Markdown one also as it reads. */
export function TextEditor({
  file,
  draft,
  notice,
  saving = false,
  onDraft,
  onSave,
  onCancel,
  onDelete,
  onOpenPath,
  back,
  pathShown = false,
}: ConfigEditorProps): JSX.Element {
  const mode = useMarkdownMode();
  const document = isMarkdownDocument(file.path);
  return (
    <>
      <EditorChrome
        title={file.path.slice(file.path.lastIndexOf("/") + 1)}
        notice={notice}
        saving={saving}
        back={back}
        onCancel={onCancel}
        onSave={onSave}
        {...(onDelete === undefined ? {} : { onDelete })}
      >
        {document && <MarkdownModeSwitch {...mode} />}
      </EditorChrome>
      {!pathShown && (
        <p className="hint">
          <code>{file.path}</code>
        </p>
      )}
      <div className="file-editor-body">
        {document ? (
          <MarkdownDocument
            {...mode}
            value={draft}
            onChange={onDraft}
            remember={documentKey("config-file", file.path)}
            files={{ from: file.path, onOpen: onOpenPath }}
          />
        ) : (
          <CodeEditor
            fill
            language={languageForFile(file.path)}
            value={draft}
            onChange={onDraft}
            remember={documentKey("config-file", file.path)}
          />
        )}
      </div>
    </>
  );
}

const EDITORS: Readonly<Record<ConfigFileType, ComponentType<ConfigEditorProps>>> = {
  script: ScriptEditor,
  prompt: PromptEditor,
  subagent: ProfileEditor,
  harness: HarnessProfileEditor,
  container: ContainerProfileEditor,
  step: StepEditor,
  workflow: TemplateEditor,
  principle: PrinciplesEditor,
  decision: PrinciplesEditor,
};

/** Whether a path is a skill's `SKILL.md`: the file a skill's folder opens as. One at the top of a
 * root is no skill's (a skill is a folder in it). */
export const isSkillFile = (path: string): boolean => path.endsWith(`/${SKILL_FILE}`);

/** The editor a file opens in: its type's, a skill's for a `SKILL.md`, or text. */
export const editorFor = (type: ConfigFileType | undefined, path = ""): ComponentType<ConfigEditorProps> =>
  type !== undefined ? EDITORS[type] : isSkillFile(path) ? SkillEditor : TextEditor;
