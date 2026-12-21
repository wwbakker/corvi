/** The workflow files a template being edited reads: the step files and the other templates its
 * references and blocks name, found as the template's own place sees them (`config-files`), and why
 * one cannot be read here. */
import { useMemo } from "react";
import { Result } from "effect";

import type { WorkflowDefinition, WorkflowStepTemplateDto } from "@corvi/contracts/change-workflow";
import { nameOfIdentity } from "@corvi/contracts/config-files";
import { parseWorkflowStepFile, type WorkflowStepTemplate } from "@corvi/change-workflow/model";
import { type TemplateLookup } from "@corvi/change-workflow/blocks";
import { makeTemplateResolver } from "@corvi/change-workflow/discovery";
import {
  fileNamed,
  useConfigFilesSeen,
  type ConfigEditorFile,
  type ConfigPlace,
  type FilesStatus,
} from "../config-files/configFiles.ts";
import { type UnresolvedReference } from "./StepInspector.tsx";
import { type WorkflowTool } from "./WorkflowInspectors.tsx";

export type { FilesStatus };

/** A workflow step file that parsed, as a template's references read it. */
export type StepFile = {
  readonly file: ConfigEditorFile;
  readonly step: WorkflowStepTemplate;
};

/** Whether a file is in the same place. */
export const besides = (file: ConfigEditorFile, other: ConfigEditorFile): boolean =>
  file.place.id === other.place.id;

/** The file a template's reference names — a step file, or another template — as the template's
 * place sees it. A change may see a more specific file when it attaches the template; this is what
 * the template says on its own. */
export const fileFor = (
  files: readonly ConfigEditorFile[],
  template: ConfigEditorFile,
  reference: string,
): ConfigEditorFile | undefined => fileNamed(files, template, reference);

export const stepFileFor = (
  stepFiles: readonly StepFile[],
  template: ConfigEditorFile,
  reference: string,
): StepFile | undefined => {
  const file = fileFor(
    stepFiles.map((one) => one.file),
    template,
    reference,
  );
  return stepFiles.find((one) => one.file === file);
};

/** The shortest reference that names `file` from `from`: its bare name while that names it alone,
 * else its path. What the toolbox writes into a template. */
export const referenceTo = (
  files: readonly ConfigEditorFile[],
  from: ConfigEditorFile,
  file: ConfigEditorFile,
): string => {
  const name = nameOfIdentity(file.id);
  return fileFor(files, from, name) === file ? name : file.id;
};

/** Every workflow template the template's place sees, for its blocks. */
export const useTemplateFiles = (
  place: ConfigPlace,
): {
  readonly files: readonly ConfigEditorFile[];
  readonly status: FilesStatus;
  readonly reload: () => void;
} => useConfigFilesSeen(place, WORKFLOW_TYPES);

const WORKFLOW_TYPES = ["workflow"] as const;
const STEP_TYPES = ["step"] as const;

/** What the blocks of the template being edited read: each inner template with its own references
 * and blocks filled in, and the ones the toolbox can offer. The draft stands in for its own file, so
 * a template that would contain this one is not offered, and is said to when it is pointed to. */
export const useBlockTemplates = (
  template: ConfigEditorFile,
  draft: string,
  files: readonly ConfigEditorFile[],
  stepFiles: readonly StepFile[],
): { readonly lookup: TemplateLookup; readonly workflows: readonly WorkflowTool[] } =>
  useMemo(() => {
    const edited = { ...template, text: draft };
    const all = [...files.filter((one) => one.path !== edited.path || !besides(one, edited)), edited];
    const lookup = makeTemplateResolver<ConfigEditorFile>({
      stepFor: (one, id) => stepFileFor(stepFiles, one, id)?.step,
      templateFor: (one, id) => fileFor(all, one, id),
    }).lookupFor(edited);
    const workflows = all.flatMap((file): WorkflowTool[] => {
      if (file === edited || file.enabled === false) return [];
      const reference = referenceTo(all, edited, file);
      if (fileFor(all, edited, reference) !== file) return [];
      const source = lookup(reference);
      if (source === undefined || !("definition" in source)) return [];
      return [
        {
          key: file.key,
          id: reference,
          label: source.definition.label,
          source: file.place.source,
          ...(file.place.source === "workspace" ? { sourceLabel: file.place.label } : {}),
          definition: source.definition,
        },
      ];
    });
    return { lookup, workflows };
  }, [template, draft, files, stepFiles]);

/** Every workflow step the template's place sees, as the canvas's toolbox offers them (each by the
 * shortest reference that names it), every step file that parsed (for a template's references,
 * turned-off ones included), whether they are read yet, and a way to read them again after one is
 * saved. */
export const useStepLibrary = (
  template: ConfigEditorFile,
): {
  readonly library: readonly WorkflowStepTemplateDto[];
  readonly stepFiles: readonly StepFile[];
  readonly status: FilesStatus;
  readonly reload: () => void;
} => {
  const { files, status, reload } = useConfigFilesSeen(template.place, STEP_TYPES);
  const stepFiles = useMemo(
    () =>
      files.flatMap((file): StepFile[] => {
        const parsed = parseWorkflowStepFile(file.text);
        return Result.isSuccess(parsed) ? [{ file, step: parsed.success }] : [];
      }),
    [files],
  );
  const library = useMemo(
    () =>
      stepFiles.flatMap(({ file, step }): WorkflowStepTemplateDto[] => {
        // A step turned off is not offered, here as in the change's own toolbox.
        if (step.enabled === false) return [];
        const { enabled: _enabled, ...rest } = step;
        return [
          {
            key: file.key,
            id: referenceTo(
              stepFiles.map((one) => one.file),
              template,
              file,
            ),
            source: file.place.source,
            ...(file.place.source === "workspace" ? { sourceLabel: file.place.label } : {}),
            ...rest,
          },
        ];
      }),
    [stepFiles, template],
  );
  return { library, stepFiles, status, reload };
};

/** Why a template's block has no content here: as for a step file, or the template it points to
 * cannot be used itself. Undefined when it has. */
const unresolvedBlock = (
  workflow: string,
  status: FilesStatus,
  lookup: TemplateLookup,
): UnresolvedReference | undefined => {
  const source = lookup(workflow);
  if (source !== undefined && "definition" in source) return undefined;
  if (status === "loading") return { message: "Reading the workflow files…", missing: false };
  if (status === "failed") return { message: "The workflow files could not be read.", missing: false };
  return {
    message:
      source === undefined
        ? `No workflow template "${workflow}" here, or several: name one by its path, create it, or delete this block. Until then no change can use this template.`
        : `The workflow template "${workflow}" cannot be used here: ${source.reasons.join("; ")}. Until that is fixed no change can use this template.`,
    missing: true,
  };
};

/** Why a template's referenced steps have no content here, by step id: the step files are not
 * read yet (or could not be), or no one file is named. Such a step is neither copied nor saved: it
 * would be empty. */
export const unresolvedOf = (
  definition: WorkflowDefinition | undefined,
  status: FilesStatus,
  lookup: (reference: string) => StepFile | undefined,
  templates: TemplateLookup,
): ReadonlyMap<string, UnresolvedReference> =>
  new Map(
    (definition?.steps ?? []).flatMap((step): [string, UnresolvedReference][] => {
      if (step.workflow !== undefined) {
        const unresolved = unresolvedBlock(step.workflow, status, templates);
        return unresolved === undefined ? [] : [[step.id, unresolved]];
      }
      if (step.step === undefined || lookup(step.step) !== undefined) return [];
      if (status === "loading")
        return [[step.id, { message: "Reading the workflow step files…", missing: false }]];
      if (status === "failed")
        return [[step.id, { message: "The workflow step files could not be read.", missing: false }]];
      return [
        [
          step.id,
          {
            message: `No workflow step "${step.step}" here, or several: name one by its path, create it, or delete this step. Until then no change can use this template.`,
            missing: true,
          },
        ],
      ];
    }),
  );
