/** The workflow files a template on the Workflows page reads: the step files and the other templates
 * its references and blocks name, found as the template's own scope sees them, and why one cannot
 * be read here. */
import { useEffect, useMemo, useState } from "react";
import { Result } from "effect";

import type { WorkflowDefinition, WorkflowStepTemplateDto } from "@corvi/contracts/change-workflow";
import type { ProfileFileDto } from "@corvi/contracts/profile-files";
import { parseWorkflowStepFile, STEP_ID, type WorkflowStepTemplate } from "@corvi/change-workflow/model";
import { type TemplateLookup } from "@corvi/change-workflow/blocks";
import { keyOf, makeTemplateResolver } from "@corvi/change-workflow/discovery";
import { apiClient } from "../app-root/api.ts";
import { type UnresolvedReference } from "./StepInspector.tsx";
import { type WorkflowTool } from "./WorkflowInspectors.tsx";

/** A workflow step file that parsed, as a template's references read it. */
export type StepFile = {
  readonly file: ProfileFileDto;
  readonly step: WorkflowStepTemplate;
};

/** Whether a file is in the same place: the same scope, and workspace or checkout. */
export const besides = (file: ProfileFileDto, other: ProfileFileDto): boolean =>
  file.scope === other.scope && file.workspace === other.workspace && file.repository === other.repository;

/** The file a template's reference names — a step file, or another template — as the template's own
 * scope sees it: its own workspace's file (a shipped template: the shipped one), else the global one.
 * A checkout's files are not listed here, so a checkout's template is not judged (see
 * `unresolvedOf`). A change may see a more specific file when it attaches the template; this is what
 * the template says on its own. */
export const fileFor = (
  files: readonly ProfileFileDto[],
  template: ProfileFileDto,
  id: string,
): ProfileFileDto | undefined => {
  const same = files.filter((one) => one.id === id);
  return same.find((one) => besides(one, template)) ?? same.find((one) => one.scope === "global");
};

export const stepFileFor = (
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
export type FilesStatus = "loading" | "ready" | "failed";

/** Every workflow template the files list, for the blocks of the one being edited. */
export const useTemplateFiles = (): {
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
export const useBlockTemplates = (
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
export const useStepLibrary = (): {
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
export const unresolvedOf = (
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
export const keyOfFile = (file: ProfileFileDto): string =>
  keyOf(file.scope, file.scope === "repository" ? file.repository : file.workspace, file.id);
