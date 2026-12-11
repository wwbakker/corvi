/** The Workflows page: the reusable files a change's workflow is made from, by scope, in the shared
 * `FileListPage` frame — its Templates tab and its Steps tab. A workflow step is Markdown with frontmatter
 * and edits as text; a workflow template is a graph, so it edits on the same canvas as a change's
 * workflow — with its YAML a click away. Neither tab touches a change's own workflow: that is a
 * copy, and changes on its Workflow tab. */
import { type JSX, useEffect, useMemo, useState } from "react";
import { Result } from "effect";

import type { WorkflowDefinition, WorkflowStepTemplateDto } from "@corvi/contracts/change-workflow";
import type { ProfileFileDto } from "@corvi/contracts/profile-files";
import { workflowStepFields } from "@corvi/change-workflow/fields";
import {
  parseWorkflowDefinition,
  parseWorkflowStepFile,
  serializeWorkflowDefinition,
  serializeWorkflowStepFile,
  STEP_ID,
  type WorkflowStepTemplate,
} from "@corvi/change-workflow/model";
import {
  expandBlocks,
  extractBlock,
  writeOutBlock,
  type TemplateLookup,
} from "@corvi/change-workflow/blocks";
import {
  hidesSavedStep,
  keyOf,
  makeTemplateResolver,
  resolveTemplate,
} from "@corvi/change-workflow/discovery";
import { validateDefinition } from "@corvi/change-workflow/validate";
import { apiClient } from "../app-root/api.ts";
import { FileEditor, type EditorFile } from "../app-root/ui/FileEditor.tsx";
import { FileListPage } from "../app-root/ui/FileListPage.tsx";
import { FieldDocs } from "../app-root/ui/FieldDocs.tsx";
import type { LeaveGuard, WorkflowsTab } from "../app-root/navigation.ts";
import { MarkdownEditor } from "../editor/client/CodeEditor.tsx";
import { documentKey } from "../app-root/remember.ts";
import { type UnresolvedReference } from "./StepInspector.tsx";
import { WorkflowCanvas } from "./WorkflowCanvas.tsx";
import { type WorkflowTool } from "./WorkflowInspectors.tsx";
import { SaveAsDialog, StepFileDialog, useExistingWorkflowFiles } from "./WorkflowDialogs.tsx";
import { EditorChrome } from "../app-root/ui/EditorChrome.tsx";

type EditorProps = {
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

function StepEditor(props: EditorProps): JSX.Element {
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

/** A workflow step file that parsed, as a template's references read it. */
type StepFile = {
  readonly file: ProfileFileDto;
  readonly step: WorkflowStepTemplate;
};

/** Whether a file is in the same place: the same scope, and workspace or checkout. */
const besides = (file: ProfileFileDto, other: ProfileFileDto): boolean =>
  file.scope === other.scope && file.workspace === other.workspace && file.repository === other.repository;

/** The file a template's reference names — a step file, or another template — as the template's own
 * scope sees it: its own workspace's file (a shipped template: the shipped one), else the global one.
 * A checkout's files are not listed here, so a checkout's template is not judged (see
 * `unresolvedOf`). A change may see a more specific file when it attaches the template; this is what
 * the template says on its own. */
const fileFor = (
  files: readonly ProfileFileDto[],
  template: ProfileFileDto,
  id: string,
): ProfileFileDto | undefined => {
  const same = files.filter((one) => one.id === id);
  return same.find((one) => besides(one, template)) ?? same.find((one) => one.scope === "global");
};

const stepFileFor = (
  stepFiles: readonly StepFile[],
  template: ProfileFileDto,
  id: string,
): StepFile | undefined => {
  const file = fileFor(
    stepFiles.map((one) => one.file),
    template,
    id,
  );
  return stepFiles.find((one) => one.file === file);
};

/** Whether the files a template can point to are read: until they are, no reference is called
 * missing. */
type FilesStatus = "loading" | "ready" | "failed";

/** Every workflow template the files list, for the blocks of the one being edited. */
const useTemplateFiles = (): {
  readonly files: readonly ProfileFileDto[];
  readonly status: FilesStatus;
  readonly reload: () => void;
} => {
  const [files, setFiles] = useState<readonly ProfileFileDto[]>([]);
  const [status, setStatus] = useState<FilesStatus>("loading");
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let alive = true;
    apiClient.workflow.templates
      .files()
      .then((listing) => {
        if (!alive) return;
        setFiles(listing.files);
        setStatus("ready");
      })
      .catch(() => alive && setStatus("failed"));
    return () => {
      alive = false;
    };
  }, [generation]);
  return {
    files,
    status,
    // Until the files are read again, a block of one just saved is not called missing.
    reload: () => {
      setStatus("loading");
      setGeneration((n) => n + 1);
    },
  };
};

/** What the blocks of the template being edited read: each inner template with its own references
 * and blocks filled in, and the ones the toolbox can offer. The draft stands in for its own file, so
 * a template that would contain this one is not offered, and is said to when it is pointed to. */
const useBlockTemplates = (
  template: ProfileFileDto,
  draft: string,
  files: readonly ProfileFileDto[],
  stepFiles: readonly StepFile[],
): { readonly lookup: TemplateLookup; readonly workflows: readonly WorkflowTool[] } =>
  useMemo(() => {
    const edited = { ...template, text: draft };
    const all = [...files.filter((one) => one.id !== edited.id || !besides(one, edited)), edited];
    const lookup = makeTemplateResolver<ProfileFileDto>({
      stepFor: (one, id) => stepFileFor(stepFiles, one, id)?.step,
      templateFor: (one, id) => fileFor(all, one, id),
    }).lookupFor(edited);
    const ids = [...new Set(all.filter((one) => STEP_ID.test(one.id)).map((one) => one.id))];
    const workflows = ids.flatMap((id): WorkflowTool[] => {
      const file = fileFor(all, edited, id);
      const source = lookup(id);
      if (file === undefined || source === undefined || !("definition" in source)) return [];
      const sourceLabel = file.workspaceLabel ?? file.workspace;
      return [
        {
          key: keyOfFile(file),
          id,
          label: source.definition.label,
          source: file.scope,
          ...(sourceLabel === undefined ? {} : { sourceLabel }),
          definition: source.definition,
        },
      ];
    });
    return { lookup, workflows };
  }, [template, draft, files, stepFiles]);

/** Every workflow step the files list, as the canvas's toolbox offers them, every step file that
 * parsed (for a template's references, turned-off ones included), whether they are read yet, and
 * a way to read them again after one is saved. The shipped files are not offered: their copies in
 * the global folder are. */
const useStepLibrary = (): {
  readonly library: readonly WorkflowStepTemplateDto[];
  readonly stepFiles: readonly StepFile[];
  readonly status: FilesStatus;
  readonly reload: () => void;
} => {
  const [files, setFiles] = useState<readonly ProfileFileDto[]>([]);
  const [status, setStatus] = useState<FilesStatus>("loading");
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let alive = true;
    apiClient.workflow.steps
      .files()
      .then((listing) => {
        if (!alive) return;
        setFiles(listing.files);
        setStatus("ready");
      })
      .catch(() => alive && setStatus("failed"));
    return () => {
      alive = false;
    };
  }, [generation]);
  const stepFiles = useMemo(
    () =>
      files.flatMap((file): StepFile[] => {
        const parsed = parseWorkflowStepFile(file.text);
        return Result.isSuccess(parsed) ? [{ file, step: parsed.success }] : [];
      }),
    [files],
  );
  const steps = useMemo(
    () =>
      files.flatMap((file): WorkflowStepTemplateDto[] => {
        if (file.scope === "builtin") return [];
        const parsed = parseWorkflowStepFile(file.text);
        // A step turned off is not offered, here as in the change's own toolbox.
        if (Result.isFailure(parsed) || parsed.success.enabled === false) return [];
        const { enabled: _enabled, ...step } = parsed.success;
        const origin = file.scope === "repository" ? file.repository : file.workspace;
        const sourceLabel = file.workspaceLabel ?? origin;
        return [
          {
            key: keyOf(file.scope, origin, file.id),
            id: file.id,
            source: file.scope,
            ...(sourceLabel === undefined ? {} : { sourceLabel }),
            ...step,
          },
        ];
      }),
    [files],
  );
  return {
    library: steps,
    stepFiles,
    status,
    // Until the files are read again, a reference to one just saved is not called missing.
    reload: () => {
      setStatus("loading");
      setGeneration((n) => n + 1);
    },
  };
};

/** Why a template's block has no content here: as for a step file, or the template it points to
 * cannot be used itself. Undefined when it has. */
const unresolvedBlock = (
  workflow: string,
  template: ProfileFileDto,
  status: FilesStatus,
  lookup: TemplateLookup,
): UnresolvedReference | undefined => {
  const source = lookup(workflow);
  if (source !== undefined && "definition" in source) return undefined;
  if (status === "loading") return { message: "Reading the workflow files…", missing: false };
  if (status === "failed") return { message: "The workflow files could not be read.", missing: false };
  if (template.scope === "repository")
    return {
      message: `Read from the checkout's workflow template "${workflow}" (or the workspace's, or global) when a change attaches this template.`,
      missing: false,
    };
  return {
    message:
      source === undefined
        ? `The workflow template "${workflow}" is missing: create it on the Workflows page's Templates tab, or delete this block. Until then no change can use this template.`
        : `The workflow template "${workflow}" cannot be used here: ${source.reasons.join("; ")}. Until that is fixed no change can use this template.`,
    missing: true,
  };
};

/** Why a template's referenced steps have no content here, by step id: the step files are not
 * read yet (or could not be), a checkout's template reads its checkout's files (not listed on this
 * page), or the file is missing. Such a step is neither copied nor saved: it would be empty. */
const unresolvedOf = (
  definition: WorkflowDefinition | undefined,
  template: ProfileFileDto,
  status: FilesStatus,
  lookup: (id: string) => StepFile | undefined,
  templates: TemplateLookup,
): ReadonlyMap<string, UnresolvedReference> =>
  new Map(
    (definition?.steps ?? []).flatMap((step): [string, UnresolvedReference][] => {
      if (step.workflow !== undefined) {
        const unresolved = unresolvedBlock(step.workflow, template, status, templates);
        return unresolved === undefined ? [] : [[step.id, unresolved]];
      }
      if (step.step === undefined || lookup(step.step) !== undefined) return [];
      if (status === "loading")
        return [[step.id, { message: "Reading the workflow step files…", missing: false }]];
      if (status === "failed")
        return [[step.id, { message: "The workflow step files could not be read.", missing: false }]];
      if (template.scope === "repository")
        return [
          [
            step.id,
            {
              message: `Read from the checkout's workflow step "${step.step}" (or the workspace's, or global) when a change attaches this template.`,
              missing: false,
            },
          ],
        ];
      return [
        [
          step.id,
          {
            message: `The workflow step "${step.step}" is missing: create it on the Workflows page's Steps tab, or delete this step. Until then no change can use this template.`,
            missing: true,
          },
        ],
      ];
    }),
  );

/** The key a listed file has in a change's library: `global:plan`, `workspace:<id>:plan`. */
const keyOfFile = (file: ProfileFileDto): string =>
  keyOf(file.scope, file.scope === "repository" ? file.repository : file.workspace, file.id);

function TemplateEditor({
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
  const [savedStep, setSavedStep] = useState<string | null>(null);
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
    if (inner === undefined) setSavedStep(`no workflow template "${id}" to open here`);
    else onOpen(inner);
  };
  const writeOut = (step: string): void => {
    if (definition === undefined) return;
    const written = writeOutBlock(definition, step, templates);
    if (written.reasons.length > 0) setSavedStep(written.reasons.join("; "));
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
        notice={notice ?? savedStep}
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
          {...(file.scope === "global" || file.scope === "workspace" ? { onOpenTemplate: openTemplate } : {})}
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
              setSavedStep(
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
              setSavedStep(`saved workflow step ${stepFile.id}`);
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

type TabProps = { tabs: JSX.Element; onGuard: (guard: LeaveGuard | null) => void };

function WorkflowTemplatesTab({ tabs, onGuard }: TabProps): JSX.Element {
  return (
    <FileListPage
      onGuard={onGuard}
      tabs={tabs}
      builtins
      api={apiClient.workflow.templates}
      view={{ name: "workflows", tab: "templates" }}
      pageClass="workflow-templates-page"
      title="Workflow templates"
      hint="A workflow template is a graph of workflow steps, and of other templates as blocks, that a change can start from: attaching one copies it into the change, where it can be changed without touching the template. Each template is one YAML file."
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
      toggles={false}
    />
  );
}

function WorkflowStepsTab({ tabs, onGuard }: TabProps): JSX.Element {
  return (
    <FileListPage
      onGuard={onGuard}
      tabs={tabs}
      builtins
      api={apiClient.workflow.steps}
      view={{ name: "workflows", tab: "steps" }}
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

const TAB_TITLES: Readonly<Record<WorkflowsTab, string>> = { templates: "Templates", steps: "Steps" };

/** The sidebar's Workflows entry: the templates and the steps, a tab each. A tab is part of the
 * view, so changing it is a navigation: the URL says which, and unsaved edits are asked about
 * first, as on leaving the page. */
export function WorkflowsPage({
  tab,
  onTab,
  onGuard,
}: {
  tab: WorkflowsTab;
  onTab: (tab: WorkflowsTab) => void;
  onGuard: (guard: LeaveGuard | null) => void;
}): JSX.Element {
  const tabs = (
    <nav className="tabs workflows-tabs" aria-label="Workflows">
      {(["templates", "steps"] as const).map((one) => (
        <button
          key={one}
          type="button"
          className={tab === one ? "tab current" : "tab"}
          aria-current={tab === one ? "page" : undefined}
          onClick={() => onTab(one)}
        >
          {TAB_TITLES[one]}
        </button>
      ))}
    </nav>
  );
  return tab === "templates" ? (
    <WorkflowTemplatesTab key="templates" tabs={tabs} onGuard={onGuard} />
  ) : (
    <WorkflowStepsTab key="steps" tabs={tabs} onGuard={onGuard} />
  );
}
