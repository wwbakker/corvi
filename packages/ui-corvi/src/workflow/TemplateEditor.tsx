/** A workflow template's editor (the registry's for `.workflow.yaml`): its graph on the shared
 * canvas, or its YAML, and what it does with the files it points to — opening, writing out and
 * saving steps and templates, in the template's own place. */
import { type JSX, useMemo, useState } from "react";
import { Result } from "effect";

import {
  parseWorkflowDefinition,
  parseWorkflowStepFile,
  serializeWorkflowDefinition,
  templateTurnedOff,
  serializeWorkflowStepFile,
} from "@corvi/change-workflow/model";
import { expandBlocks, extractBlock, writeOutBlock } from "@corvi/change-workflow/blocks";
import { hidesSavedStep, resolveTemplate } from "@corvi/change-workflow/discovery";
import { writeYamlKey } from "@corvi/markdown/fields";
import { keyOf } from "@corvi/markdown/scoped";
import { validateDefinition } from "@corvi/change-workflow/validate";
import { MarkdownEditor } from "../editor/client/CodeEditor.tsx";
import { documentKey } from "../app-root/remember.ts";
import { WorkflowCanvas } from "./WorkflowCanvas.tsx";
import { replacedBy, SaveAsDialog, StepFileDialog, useExistingWorkflowFiles } from "./WorkflowDialogs.tsx";
import { EditorChrome } from "../app-root/ui/EditorChrome.tsx";
import {
  besides,
  fileFor,
  stepFileFor,
  unresolvedOf,
  useBlockTemplates,
  useStepLibrary,
  useTemplateFiles,
  type FilesStatus,
  type StepFile,
} from "./templateFiles.ts";
import {
  newFilePath,
  readConfigFiles,
  writeWholeFile,
  type ConfigPlace,
} from "../config-files/configFiles.ts";
import { identityOf } from "@corvi/contracts/config-files";
import type { ConfigEditorProps as EditorProps } from "../config-files/editors.tsx";

export function TemplateEditor({
  file,
  draft,
  notice,
  saving = false,
  onDraft,
  onSave,
  onCancel,
  onDelete,
  onOpen,
  back,
  pathShown = false,
}: EditorProps): JSX.Element {
  const { library: allSteps, stepFiles, status: stepStatus, reload: reloadLibrary } = useStepLibrary(file);
  const {
    files: templateFiles,
    status: templateStatus,
    reload: reloadTemplates,
  } = useTemplateFiles(file.place);
  const status: FilesStatus =
    stepStatus === "ready" ? templateStatus : stepStatus === "failed" ? "failed" : "loading";
  const { lookup: templates, workflows } = useBlockTemplates(file, draft, templateFiles, stepFiles);
  const [source, setSource] = useState(false);
  const [savingStep, setSavingStep] = useState<string | null>(null);
  // What this editor last said (a save, a refusal), beside what the page says of the file itself.
  const [note, say] = useState<string | null>(null);
  // The steps a save would replace, read afresh each time the dialog opens.
  const loadSteps = useMemo(
    () => (savingStep === null ? null : () => readConfigFiles([file.place], ["step"])),
    [savingStep === null, file.place],
  );
  const existingSteps = useExistingWorkflowFiles(loadSteps);
  const [editingStepFile, setEditingStepFile] = useState<StepFile | null>(null);
  // The steps "Make a template of these steps…" is saving, while its dialog is open.
  const [extracting, setExtracting] = useState<readonly string[] | null>(null);
  const loadTemplates = useMemo(
    () => (extracting === null ? null : () => readConfigFiles([file.place], ["workflow"])),
    [extracting === null, file.place],
  );
  const existingTemplates = useExistingWorkflowFiles(loadTemplates);
  const lookup = useMemo(() => (id: string) => stepFileFor(stepFiles, file, id), [stepFiles, file]);
  // The toolbox offers what this template can point to: a step another workspace has (or one a
  // more specific file shadows) would be a reference to a file the template does not read.
  const library = useMemo(
    () =>
      allSteps.filter((tool) => {
        const found = lookup(tool.id);
        return found !== undefined && found.file.key === tool.key;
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
    () => unresolvedOf(definition, status, lookup, templates),
    [definition, status, lookup, templates],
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
  // A step or a template made of steps is saved in the template's own place: never beside a
  // shipped one, which is read-only.
  const savesSteps = file.place.source !== "builtin";
  /** The template's text after an edit on the canvas: a template turned off stays off (the
   * definition does not carry `enabled`, the file does). */
  const serialize = (next: Parameters<typeof serializeWorkflowDefinition>[0]): string => {
    const text = serializeWorkflowDefinition(next);
    return templateTurnedOff(draft) ? (writeYamlKey(text, "enabled", false) ?? text) : text;
  };
  /** The template a block points to, as this template reads it, opened in this editor. */
  const openTemplate = (id: string): void => {
    const inner = fileFor(
      templateFiles.filter((one) => one.path !== file.path || !besides(one, file)),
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
    else onDraft(serialize(written.value));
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
  /** Where a step or a template made here under `id` goes, and how this template then names it:
   * a bare name that finds a file there (the one the dialog asked to overwrite) is that file; the
   * reference is the file's name while that name finds it alone there, else its whole identity. */
  const targetOf = (
    type: "step" | "workflow",
    id: string,
  ): {
    readonly place: ConfigPlace;
    readonly path: string;
    readonly reference: string;
    readonly name: string;
    readonly identity: string;
  } => {
    const place: ConfigPlace = file.place;
    const existing = type === "step" ? existingSteps : existingTemplates;
    const here = existing.status === "read" ? existing.files : [];
    const found = replacedBy(here, id);
    const named = found?.id ?? id;
    const path = newFilePath(place, type, named);
    const inside =
      place.prefix !== undefined && path.startsWith(place.prefix) ? path.slice(place.prefix.length) : path;
    const identity = identityOf(inside) ?? named;
    const name = named.slice(named.lastIndexOf("/") + 1);
    const others = here.filter((one) => one !== found && one.id.slice(one.id.lastIndexOf("/") + 1) === name);
    return { place, path, reference: others.length === 0 ? name : identity, name, identity };
  };
  /** Write a step or a template made here where `targetOf` puts it: its key back. */
  const saveFile = async (target: ReturnType<typeof targetOf>, text: string): Promise<string> => {
    await writeWholeFile(target.place, target.path, text);
    return keyOf(target.place.source, undefined, identityOf(target.path) ?? target.reference);
  };
  const placeLabel = file.place.source === "repository" ? `${file.place.label}'s .corvi/` : "this workspace";
  // YAML that does not read has no graph to show: the source stays until it reads again.
  const showingSource = source || definition === undefined;
  const messages = (
    <>
      {problems.length > 0 && (
        <div className="error-banner" role="alert">
          {problems.join("; ")}
        </div>
      )}
      {warnings.map((warning) => (
        <div key={warning} className="notice warn">
          {warning}
        </div>
      ))}
    </>
  );
  return (
    <>
      <EditorChrome
        title={file.label ?? file.id}
        // What this editor just did comes first; the page's standing notice (the built-in this
        // template hides) otherwise.
        notice={note ?? notice}
        saving={saving}
        onCancel={onCancel}
        onSave={onSave}
        {...(onDelete === undefined ? {} : { onDelete })}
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
      {!pathShown && (
        <p className="hint">
          <code>{file.path}</code>
        </p>
      )}
      {showingSource ? (
        <>
          <div className="file-editor-body">
            <MarkdownEditor
              fill
              value={draft}
              onChange={onDraft}
              remember={documentKey("workflow-template", file.path)}
              placeholder="label, instructions, start, steps and edges, in YAML."
            />
          </div>
          <div className="workflow-messages">{messages}</div>
        </>
      ) : (
        <WorkflowCanvas
          definition={definition}
          library={library}
          onChange={(next) => onDraft(serialize(next))}
          {...(savesSteps ? { onSaveStep: setSavingStep } : {})}
          references
          messages={messages}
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
          place={placeLabel}
          onCancel={() => setExtracting(null)}
          onConfirm={async (id) => {
            const target = targetOf("workflow", id);
            if (target.place.id === file.place.id && target.identity === file.id)
              return "a template cannot contain itself: pick another id";
            // A more specific template this one reads instead, by the name it will write, would hide
            // the one saved.
            const reads = fileFor(templateFiles, file, target.reference);
            if (reads !== undefined && hidesSavedStep(reads.place.source, file.place.source))
              return `this template reads the workflow template "${target.reference}" from ${reads.path}: pick another id`;
            const taken = (candidate: string): boolean =>
              definition.steps.some((step) => step.id === candidate && !extracting.includes(step.id)) ||
              (definition.blocks ?? []).some((one) => one.id === candidate);
            // The block is a step of this graph: its id is the template's name, never a path.
            let block = target.name;
            for (let n = 2; taken(block); n++) block = `${target.name}-${n}`;
            const made = extractBlock(definition, extracting, {
              block,
              workflow: target.reference,
              label: target.name,
            });
            if ("reasons" in made) return made.reasons.join("; ");
            try {
              const key = await saveFile(target, serializeWorkflowDefinition(made.template));
              // The steps become a block of the template just saved; saving this template keeps them
              // so, and Cancel leaves it as it was (the new template stays).
              onDraft(serialize(made.definition));
              setExtracting(null);
              say(`saved workflow template ${key}`);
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
              await writeWholeFile(stepFile.place, stepFile.path, text);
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
          place={placeLabel}
          onCancel={() => setSavingStep(null)}
          onConfirm={async (id) => {
            const step = definition.steps.find((one) => one.id === savingStep);
            if (step === undefined) return `no step "${savingStep}"`;
            // The dialog asked before saving over a file in that place. A more specific file this
            // template reads instead would hide the one saved: the step would not say what was saved.
            const target = targetOf("step", id);
            const reads = lookup(target.reference);
            if (reads !== undefined && hidesSavedStep(reads.file.place.source, file.place.source))
              return `this template reads the workflow step "${target.reference}" from ${reads.file.path}: pick another id, or change that file with Edit step file`;
            try {
              const key = await saveFile(target, serializeWorkflowStepFile(step));
              // The copy becomes a reference to the file it was saved as; saving the template
              // keeps it so, and Cancel leaves the template as it was.
              onDraft(
                serialize({
                  ...definition,
                  steps: definition.steps.map((one) =>
                    one.id === step.id ? { ...one, step: target.reference } : one,
                  ),
                }),
              );
              setSavingStep(null);
              say(`saved workflow step ${key}`);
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
