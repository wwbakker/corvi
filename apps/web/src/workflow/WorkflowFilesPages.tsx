/** The Workflow templates and Workflow steps pages: the reusable files a change's workflow is made
 * from, by scope, in the shared `FileListPage` frame. A workflow step is Markdown with frontmatter
 * and edits as text; a workflow template is a graph, so it edits on the same canvas as a change's
 * workflow — with its YAML a click away. Neither page touches a change's own workflow: that is a
 * copy, and changes on its Workflow tab. */
import { type JSX, useEffect, useMemo, useState } from "react";
import { Result } from "effect";

import type { WorkflowFileDto, WorkflowStepTemplateDto } from "@corvi/contracts/change-workflow";
import {
  parseWorkflowDefinition,
  parseWorkflowStepFile,
  serializeWorkflowDefinition,
  serializeWorkflowStepFile,
} from "@corvi/change-workflow/model";
import { keyOf } from "@corvi/change-workflow/discovery";
import { validateDefinition } from "@corvi/change-workflow/validate";
import { apiClient } from "../app-root/api.ts";
import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";
import { FileListPage } from "../app-root/ui/FileListPage.tsx";
import { FieldDocs, type FieldDoc } from "../app-root/ui/FieldDocs.tsx";
import type { LeaveGuard } from "../app-root/navigation.ts";
import { MarkdownEditor } from "../editor/client/MarkdownEditor.tsx";
import { documentKey } from "../app-root/remember.ts";
import { WorkflowCanvas } from "./WorkflowCanvas.tsx";
import { SaveAsDialog } from "./WorkflowDialogs.tsx";

type EditorProps = {
  file: WorkflowFileDto;
  draft: string;
  notice: string | null;
  onDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete: () => void;
};

/** The workflow step file's fields, in the shape the shared documentation panel renders. */
const STEP_FIELDS: readonly FieldDoc[] = [
  {
    name: "label",
    required: true,
    about: "What the step is called on the canvas, in the step button and in the agent's guide.",
    values: { kind: "text", note: "any text" },
  },
  {
    name: "kind",
    required: false,
    defaultValue: "agent",
    about:
      "Who may finish the step: the agent or the user, or only the user. The body below is the step's instructions — placeholders like {plan} and {id} are filled when the agent reads it.",
    values: { kind: "choices", choices: ["agent", "user"] },
  },
  {
    name: "halt",
    required: false,
    defaultValue: "false",
    about:
      "Halt before entering: a workflow arriving here waits until the user says continue. Dropping a step copies it, so editing this file changes workflows made afterwards, not running ones.",
    values: { kind: "choices", choices: ["true", "false"] },
  },
  {
    name: "phase",
    required: false,
    about:
      "The change's phase while the workflow is at this step: arriving here — a finished step's move, a jump, an attach — moves the change to it. Without it the phase is left alone.",
    values: { kind: "choices", choices: ["Ideation", "Implementation", "Verification", "Blocked"] },
  },
];

function StepDocs({ highlight }: { highlight?: string; file: EditorFile; draft: string }): JSX.Element {
  return (
    <FieldDocs
      docs={STEP_FIELDS}
      title="The workflow step file"
      ariaLabel="workflow step file documentation"
      highlight={highlight}
    />
  );
}

function StepEditor(props: EditorProps): JSX.Element {
  return (
    <FileEditor
      {...props}
      documentName="workflow-step"
      placeholder="YAML frontmatter (label, kind, halt, phase), then the step's instructions."
      docsKey="corvi:workflow-steps-docs"
      Docs={StepDocs}
    />
  );
}

/** Every workflow step the files list, as the canvas's toolbox offers them, and a way to read them
 * again after one is saved. The shipped files are not offered: their copies in the global folder
 * are. */
const useStepLibrary = (): readonly [readonly WorkflowStepTemplateDto[], () => void] => {
  const [files, setFiles] = useState<readonly WorkflowFileDto[]>([]);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let alive = true;
    apiClient.workflow.steps
      .files()
      .then((listing) => alive && setFiles(listing.files))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [generation]);
  const steps = useMemo(
    () =>
      files.flatMap((file): WorkflowStepTemplateDto[] => {
        if (file.scope === "builtin") return [];
        const parsed = parseWorkflowStepFile(file.text);
        if (Result.isFailure(parsed)) return [];
        const origin = file.scope === "repository" ? file.repository : file.workspace;
        const sourceLabel = file.workspaceLabel ?? origin;
        return [
          {
            key: keyOf(file.scope, origin, file.id),
            id: file.id,
            source: file.scope,
            ...(sourceLabel === undefined ? {} : { sourceLabel }),
            ...parsed.success,
          },
        ];
      }),
    [files],
  );
  return [steps, () => setGeneration((n) => n + 1)] as const;
};

function TemplateEditor({
  file,
  draft,
  notice,
  onDraft,
  onSave,
  onCancel,
  onDelete,
}: EditorProps): JSX.Element {
  const [library, reloadLibrary] = useStepLibrary();
  const [source, setSource] = useState(false);
  const [savingStep, setSavingStep] = useState<string | null>(null);
  const [savedStep, setSavedStep] = useState<string | null>(null);
  const parsed = useMemo(() => parseWorkflowDefinition(draft, file.id), [draft, file.id]);
  const definition = Result.isSuccess(parsed) ? parsed.success : undefined;
  const problems = Result.isFailure(parsed)
    ? parsed.failure.reasons
    : definition === undefined
      ? []
      : validateDefinition(definition).errors;
  // YAML that does not read has no graph to show: the source stays until it reads again.
  const showingSource = source || definition === undefined;
  return (
    <>
      <header>
        <h2>{file.label ?? file.id}</h2>
        <span className="spacer" />
        {(notice ?? savedStep) && <span className="summary">{notice ?? savedStep}</span>}
        <button
          type="button"
          disabled={definition === undefined}
          title={
            definition === undefined
              ? "the YAML does not read: fix it to see the graph"
              : showingSource
                ? "edit the graph"
                : "edit the YAML"
          }
          onClick={() => setSource(!showingSource)}
        >
          {showingSource ? "Graph" : "YAML"}
        </button>
        <button onClick={onCancel}>Cancel</button>
        <button className="create" onClick={onSave}>
          Save
        </button>
        <button onClick={onDelete}>Delete</button>
      </header>
      <p className="hint">
        <code>{file.path}</code>
        {problems.length > 0 && <> — {problems.join("; ")}</>}
      </p>
      {showingSource ? (
        <div className="action-editor">
          <MarkdownEditor
            fill
            value={draft}
            onChange={onDraft}
            remember={documentKey("workflow-template", file.path)}
            placeholder="label, instructions, start, steps and edges, in YAML."
          />
        </div>
      ) : (
        <WorkflowCanvas
          definition={definition}
          library={library}
          onChange={(next) => onDraft(serializeWorkflowDefinition(next))}
          onSaveStep={setSavingStep}
        />
      )}
      {savingStep !== null && definition !== undefined && (
        <SaveAsDialog
          what="step"
          initialId={savingStep}
          // A template of a workspace offers that workspace; any other offers only global.
          workspace={file.scope === "workspace" && file.workspace !== undefined}
          onCancel={() => setSavingStep(null)}
          onConfirm={async (id, scope) => {
            const step = definition.steps.find((one) => one.id === savingStep);
            if (step === undefined) return `no step "${savingStep}"`;
            try {
              await apiClient.workflow.steps.writeFile({
                scope,
                ...(scope === "workspace" && file.workspace !== undefined
                  ? { workspace: file.workspace }
                  : {}),
                id,
                text: serializeWorkflowStepFile(step),
              });
              setSavingStep(null);
              setSavedStep(
                `saved workflow step ${keyOf(scope, scope === "workspace" ? file.workspace : undefined, id)}`,
              );
              reloadLibrary();
              return null;
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          }}
        />
      )}
    </>
  );
}

/** A new template: one agent step, which is also its start. */
const templateFor = (id: string): string =>
  serializeWorkflowDefinition({
    label: id,
    instructions: "",
    start: "plan",
    steps: [
      { id: "plan", label: "Plan", kind: "agent", halt: false, instructions: "", position: { x: 0, y: 0 } },
    ],
    edges: [],
  });

export function WorkflowTemplatesPage({
  onGuard,
}: {
  onGuard: (guard: LeaveGuard | null) => void;
}): JSX.Element {
  return (
    <FileListPage
      onGuard={onGuard}
      builtins
      api={apiClient.workflow.templates}
      view="workflow-templates"
      pageClass="workflow-templates-page"
      title="Workflow templates"
      hint="A workflow template is a graph of workflow steps a change can start from: attaching one copies it into the change, where it can be changed without touching the template. Each template is one YAML file."
      empty="no workflow templates yet"
      repositoryHint={
        <>
          The templates a change's checkouts carry (
          <code>&lt;checkout&gt;/.corvi/workflow-templates/&lt;id&gt;.yaml</code>) — offered to changes of
          that repository before the others.
        </>
      }
      subjectNoun="workflow template"
      what="workflow template"
      templateFor={templateFor}
      Editor={TemplateEditor}
      extension=".yaml"
    />
  );
}

export function WorkflowStepsPage({ onGuard }: { onGuard: (guard: LeaveGuard | null) => void }): JSX.Element {
  return (
    <FileListPage
      onGuard={onGuard}
      builtins
      api={apiClient.workflow.steps}
      view="workflow-steps"
      pageClass="workflow-steps-page"
      title="Workflow steps"
      hint="A workflow step is a reusable step — its name, who finishes it, whether to halt before it, and its instructions — that a workflow's toolbox offers. Each step is one Markdown file with YAML frontmatter."
      empty="no workflow steps yet"
      repositoryHint={
        <>
          The steps a change's checkouts carry (
          <code>&lt;checkout&gt;/.corvi/workflow-steps/&lt;id&gt;.md</code>).
        </>
      }
      subjectNoun="workflow step"
      what="workflow step"
      templateFor={(id) =>
        `---\nlabel: ${id}\nkind: agent\n---\nWhat to do in this step, and when it is done.\n`
      }
      Editor={StepEditor}
    />
  );
}
