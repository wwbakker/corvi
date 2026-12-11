/** A workflow template's editor on the Workflows page: its graph on the shared canvas, or its YAML,
 * and what it does with the files it points to — opening, writing out and saving steps and
 * templates. */
import { type JSX, useMemo, useState } from "react";
import { Result } from "effect";

import type { ProfileFileDto } from "@corvi/contracts/profile-files";
import {
  parseWorkflowDefinition,
  parseWorkflowStepFile,
  serializeWorkflowDefinition,
  serializeWorkflowStepFile,
} from "@corvi/change-workflow/model";
import { expandBlocks, extractBlock, writeOutBlock } from "@corvi/change-workflow/blocks";
import { hidesSavedStep, keyOf, resolveTemplate } from "@corvi/change-workflow/discovery";
import { validateDefinition } from "@corvi/change-workflow/validate";
import { apiClient } from "../app-root/api.ts";
import { MarkdownEditor } from "../editor/client/CodeEditor.tsx";
import { documentKey } from "../app-root/remember.ts";
import { WorkflowCanvas } from "./WorkflowCanvas.tsx";
import { SaveAsDialog, StepFileDialog, useExistingWorkflowFiles } from "./WorkflowDialogs.tsx";
import { EditorChrome } from "../app-root/ui/EditorChrome.tsx";
import {
  besides,
  fileFor,
  keyOfFile,
  stepFileFor,
  unresolvedOf,
  useBlockTemplates,
  useStepLibrary,
  useTemplateFiles,
  type FilesStatus,
  type StepFile,
} from "./templateFiles.ts";

export type EditorProps = {
  file: ProfileFileDto;
  draft: string;
  notice: string | null;
  onDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete: () => void;
  onOpen: (file: ProfileFileDto) => void;
  back: { readonly label: string; readonly onBack: () => void } | undefined;
};

export function TemplateEditor({
  file,
  draft,
  notice,
  onDraft,
  onSave,
  onCancel,
  onDelete,
  onOpen,
  back,
}: EditorProps): JSX.Element {
  const { library: allSteps, stepFiles, status: stepStatus, reload: reloadLibrary } = useStepLibrary();
  const { files: templateFiles, status: templateStatus, reload: reloadTemplates } = useTemplateFiles();
  const status: FilesStatus =
    stepStatus === "ready" ? templateStatus : stepStatus === "failed" ? "failed" : "loading";
  const { lookup: templates, workflows } = useBlockTemplates(file, draft, templateFiles, stepFiles);
  const [source, setSource] = useState(false);
  const [savingStep, setSavingStep] = useState<string | null>(null);
  // What this editor last said (a save, a refusal), beside what the page says of the file itself.
  const [note, say] = useState<string | null>(null);
  // The steps a save would replace, read afresh each time the dialog opens.
  const existingSteps = useExistingWorkflowFiles(
    savingStep === null ? null : apiClient.workflow.steps.files,
    file.scope === "workspace" ? file.workspace : undefined,
  );
  const [editingStepFile, setEditingStepFile] = useState<StepFile | null>(null);
  // The steps "Make a template of these steps…" is saving, while its dialog is open.
  const [extracting, setExtracting] = useState<readonly string[] | null>(null);
  const existingTemplates = useExistingWorkflowFiles(
    extracting === null ? null : apiClient.workflow.templates.files,
    file.scope === "workspace" ? file.workspace : undefined,
  );
  const lookup = useMemo(() => (id: string) => stepFileFor(stepFiles, file, id), [stepFiles, file]);
  // The toolbox offers what this template can point to: a step another workspace has (or one a
  // more specific file shadows) would be a reference to a file the template does not read.
  const library = useMemo(
    () =>
      allSteps.filter((tool) => {
        const found = lookup(tool.id);
        return found !== undefined && keyOfFile(found.file) === tool.key;
      }),
    [allSteps, lookup],
  );
  const parsed = useMemo(() => parseWorkflowDefinition(draft, file.id), [draft, file.id]);
  // References are filled in from their step files; one that names no file keeps its placeholder,
  // so the graph still draws while the reason says what is missing.
  const resolved = useMemo(
    () =>
      Result.isSuccess(parsed)
        ? resolveTemplate(parsed.success, (id) => lookup(id)?.step, templates)
        : undefined,
    [parsed, lookup, templates],
  );
  const definition = resolved?.value;
  const unresolved = useMemo(
    () => unresolvedOf(definition, file, status, lookup, templates),
    [definition, file, status, lookup, templates],
  );
  // What a change would copy: the blocks' steps written out.
  const expanded = useMemo(
    () => (definition === undefined ? undefined : expandBlocks(definition, templates)),
    [definition, templates],
  );
  // Only a missing file is a problem; a reference this page cannot read is not.
  const missingReasons = (definition?.steps ?? []).flatMap((step, index) => {
    if (unresolved.get(step.id)?.missing !== true) return [];
    return step.workflow === undefined
      ? [`steps[${index}].step: no workflow step "${step.step}"`]
      : [`steps[${index}].workflow: the workflow template "${step.workflow}" is missing or cannot be used`];
  });
  const problems = Result.isFailure(parsed)
    ? parsed.failure.reasons
    : definition === undefined
      ? []
      : [
          ...missingReasons,
          ...(status === "failed" ? ["the workflow files could not be read"] : []),
          ...validateDefinition(definition).errors,
          ...(expanded?.reasons ?? []),
        ];
  // Worth a look, not a reason to refuse the save: said only of a template whose references all
  // resolved, since an unresolved one reads as an agent step with no instructions.
  const warnings =
    expanded === undefined || problems.length > 0 || unresolved.size > 0
      ? []
      : validateDefinition(expanded.value).warnings;
  // A checkout's template would need its step file in the checkout too, which this tab does not
  // write: its steps are saved to the catalogue from the Steps tab instead. The same goes for a
  // template made of its steps.
  const savesSteps = file.scope === "global" || file.scope === "workspace";
  /** The template a block points to, as this template reads it, opened in this editor. */
  const openTemplate = (id: string): void => {
    const inner = fileFor(
      templateFiles.filter((one) => one.id !== file.id || !besides(one, file)),
      file,
      id,
    );
    if (inner === undefined) say(`no workflow template "${id}" to open here`);
    else onOpen(inner);
  };
  const writeOut = (step: string): void => {
    if (definition === undefined) return;
    const written = writeOutBlock(definition, step, templates);
    if (written.reasons.length > 0) say(written.reasons.join("; "));
    else onDraft(serializeWorkflowDefinition(written.value));
  };
  /** Whether these steps can be one block, said before asking where to save them. */
  const startExtracting = (steps: readonly string[]): string | undefined => {
    if (definition === undefined) return undefined;
    // Tried under a name no step or template can have, so only the steps can be the problem.
    const tried = extractBlock(definition, steps, { block: " ", workflow: " ", label: " " });
    const reasons = "reasons" in tried ? tried.reasons : [];
    if (reasons.length > 0) return reasons.join("; ");
    setExtracting(steps);
    return undefined;
  };
  // YAML that does not read has no graph to show: the source stays until it reads again.
  const showingSource = source || definition === undefined;
  return (
    <>
      <EditorChrome
        title={file.label ?? file.id}
        notice={notice ?? note}
        onCancel={onCancel}
        onSave={onSave}
        onDelete={onDelete}
      >
        {back && (
          <button
            type="button"
            title="save or keep these changes first, then open it again"
            onClick={back.onBack}
          >
            Back to {back.label}
          </button>
        )}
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
      </EditorChrome>
      <p className="hint">
        <code>{file.path}</code>
        {warnings.length > 0 && <> — {warnings.join("; ")}</>}
      </p>
      {problems.length > 0 && (
        <div className="error-banner" role="alert">
          {problems.join("; ")}
        </div>
      )}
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
          {...(savesSteps ? { onSaveStep: setSavingStep } : {})}
          references
          workflows={workflows}
          unresolvedReferences={unresolved}
          onOpenStepFile={(id) => {
            const found = lookup(id);
            if (found !== undefined) setEditingStepFile(found);
          }}
          onOpenTemplate={openTemplate}
          onWriteOutBlock={writeOut}
          {...(savesSteps ? { onExtractTemplate: startExtracting } : {})}
        />
      )}
      {extracting !== null && definition !== undefined && (
        <SaveAsDialog
          what="template"
          hint="The chosen steps and the connections between them are saved as a template of their own; here a block pointing to it takes their place."
          initialId={extracting[0] ?? "steps"}
          existing={existingTemplates}
          workspace={file.scope === "workspace" && file.workspace !== undefined}
          onCancel={() => setExtracting(null)}
          onConfirm={async (id, scope) => {
            if (id === file.id) return "a template cannot contain itself: pick another id";
            // A more specific template this one reads instead would hide the one saved.
            const reads = fileFor(templateFiles, file, id);
            if (reads !== undefined && hidesSavedStep(reads.scope, scope))
              return `this template reads the workflow template "${id}" from ${reads.path}: pick another id`;
            const taken = (candidate: string): boolean =>
              definition.steps.some((step) => step.id === candidate && !extracting.includes(step.id)) ||
              (definition.blocks ?? []).some((one) => one.id === candidate);
            let block = id;
            for (let n = 2; taken(block); n++) block = `${id}-${n}`;
            const made = extractBlock(definition, extracting, { block, workflow: id, label: id });
            if ("reasons" in made) return made.reasons.join("; ");
            try {
              await apiClient.workflow.templates.writeFile({
                scope,
                ...(scope === "workspace" && file.workspace !== undefined
                  ? { workspace: file.workspace }
                  : {}),
                id,
                text: serializeWorkflowDefinition(made.template),
              });
              // The steps become a block of the template just saved; saving this template keeps them
              // so, and Cancel leaves it as it was (the new template stays).
              onDraft(serializeWorkflowDefinition(made.definition));
              setExtracting(null);
              say(
                `saved workflow template ${keyOf(scope, scope === "workspace" ? file.workspace : undefined, id)}`,
              );
              reloadTemplates();
              return null;
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          }}
        />
      )}
      {editingStepFile !== null && (
        <StepFileDialog
          file={editingStepFile.file}
          onCancel={() => setEditingStepFile(null)}
          onSave={async (text) => {
            const { file: stepFile } = editingStepFile;
            const parsed = parseWorkflowStepFile(text);
            if (Result.isFailure(parsed)) return parsed.failure.reasons.join("; ");
            try {
              await apiClient.workflow.steps.writeFile({
                scope: stepFile.scope === "workspace" ? "workspace" : "global",
                ...(stepFile.scope === "workspace" && stepFile.workspace !== undefined
                  ? { workspace: stepFile.workspace }
                  : {}),
                id: stepFile.id,
                text,
              });
              setEditingStepFile(null);
              say(`saved workflow step ${stepFile.id}`);
              reloadLibrary();
              return null;
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          }}
        />
      )}
      {savingStep !== null && definition !== undefined && (
        <SaveAsDialog
          what="step"
          initialId={savingStep}
          existing={existingSteps}
          // A template of a workspace offers that workspace; any other offers only global.
          workspace={file.scope === "workspace" && file.workspace !== undefined}
          onCancel={() => setSavingStep(null)}
          onConfirm={async (id, scope) => {
            const step = definition.steps.find((one) => one.id === savingStep);
            if (step === undefined) return `no step "${savingStep}"`;
            // The dialog asked before saving over a file in that place. A more specific file this
            // template reads instead would hide the one saved: the step would not say what was saved.
            const reads = lookup(id);
            if (reads !== undefined && hidesSavedStep(reads.file.scope, scope))
              return `this template reads the workflow step "${id}" from ${reads.file.path}: pick another id, or change that file with Edit step file`;
            try {
              await apiClient.workflow.steps.writeFile({
                scope,
                ...(scope === "workspace" && file.workspace !== undefined
                  ? { workspace: file.workspace }
                  : {}),
                id,
                text: serializeWorkflowStepFile(step),
              });
              // The copy becomes a reference to the file it was saved as; saving the template
              // keeps it so, and Cancel leaves the template as it was.
              onDraft(
                serializeWorkflowDefinition({
                  ...definition,
                  steps: definition.steps.map((one) => (one.id === step.id ? { ...one, step: id } : one)),
                }),
              );
              setSavingStep(null);
              say(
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
