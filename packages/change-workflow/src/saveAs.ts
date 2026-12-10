/** Saving a change's workflow as a workflow template, or one of its steps as a workflow step: what
 * the file says. Pure, over a discovery already made: writing the file, and whether one is there
 * already, are the caller's. */
import type { WorkflowSaveAsRequestDto } from "@corvi/contracts/change-workflow";
import { collapseBlocks, type TemplateLookup } from "./blocks.ts";
import { keyOf, matchesStepFile, type WorkflowDiscovery } from "./discovery.ts";
import {
  definitionOfWorkflow,
  type ChangeWorkflow,
  type WorkflowDefinition,
  type WorkflowStep,
  type WorkflowStepTemplate,
} from "./model.ts";

/** Where a save writes, as the request names it, and the workspace of the change it is made from:
 * a `workspace` save names none when it means the change's own. */
export type SaveTarget = {
  readonly request: WorkflowSaveAsRequestDto;
  readonly changeWorkspace: string;
};

/** The file of this id a template saved in the target's scope would read (a step file, or another
 * template), among the files the change's discovery kept: a global template sees global files, a
 * workspace's that workspace's and global, a checkout's its own, its change's workspace's and global.
 * None is no reference. */
const visibleFile = <T extends { readonly key: string }>(
  files: readonly T[],
  { request, changeWorkspace }: SaveTarget,
  id: string,
): T | undefined => {
  const keys =
    request.scope === "global"
      ? [keyOf("global", undefined, id)]
      : request.scope === "workspace"
        ? // Another workspace's files are not this change's to compare with: no references there.
          (request.workspace ?? changeWorkspace) !== changeWorkspace
          ? []
          : [keyOf("workspace", changeWorkspace, id), keyOf("global", undefined, id)]
        : [
            keyOf("repository", request.repository, id),
            keyOf("workspace", changeWorkspace, id),
            keyOf("global", undefined, id),
          ];
  for (const key of keys) {
    const found = files.find((one) => one.key === key);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** The templates a block of the saved template can point to: the ones its scope sees, except the
 * saved id itself and any template containing it, however deep — the saved one would contain
 * itself. A discovered template's blocks are written out, so its `blocks` name the inner ones too. */
const blockSources =
  (discovery: WorkflowDiscovery, target: SaveTarget): TemplateLookup =>
  (id) => {
    const saved = target.request.id;
    const found = visibleFile(discovery.templates, target, id);
    if (found === undefined || id === saved) return undefined;
    return found.definition.blocks?.some((block) => block.workflow === saved) === true
      ? undefined
      : { definition: found.definition };
  };

/** The workflow template a change's workflow is saved as. A block that still says what its template
 * says is folded back into a step pointing to it, and a step still saying what its step file says
 * keeps pointing to that file; one edited since, made in the workflow, or whose file the target's
 * scope does not see (a checkout's step in a global template) is saved as its own copy. */
export const templateOfWorkflow = (
  workflow: ChangeWorkflow,
  discovery: WorkflowDiscovery,
  target: SaveTarget,
): WorkflowDefinition => {
  const definition = collapseBlocks(definitionOfWorkflow(workflow), blockSources(discovery, target));
  const steps = definition.steps.map((step): WorkflowStep => {
    if (step.step === undefined) return step;
    const file = visibleFile(discovery.steps, target, step.step)?.step;
    if (file !== undefined && matchesStepFile(definition, step, file)) return step;
    const { step: _from, ...copy } = step;
    return copy;
  });
  return { ...definition, steps };
};

/** The workflow step file one step is saved as: what it says, without where it sits. */
export const stepFileOfStep = (step: WorkflowStep): WorkflowStepTemplate => {
  const { label, kind, halt, phase, outcomes, instructions } = step;
  return {
    label,
    kind,
    halt,
    ...(phase === undefined ? {} : { phase }),
    ...(outcomes === undefined ? {} : { outcomes }),
    instructions,
  };
};

/** The key of the file a save writes, which a more specific scope may shadow in the library. */
export const savedKey = ({ request, changeWorkspace }: SaveTarget): string =>
  request.scope === "global"
    ? keyOf("global", undefined, request.id)
    : request.scope === "workspace"
      ? keyOf("workspace", request.workspace ?? changeWorkspace, request.id)
      : keyOf("repository", request.repository, request.id);

/** A step file as a listing names it: where it is, not what it says. */
export type ListedStepFile = {
  readonly id: string;
  readonly scope: string;
  readonly workspace?: string;
  readonly repository?: string;
};

/** Whether the listed step files already hold the one a step save would write: saving over it
 * changes every template that points to it, so that needs `overwrite`. */
export const stepFileTaken = (
  files: readonly ListedStepFile[],
  { request, changeWorkspace }: SaveTarget,
): boolean =>
  files.some(
    (one) =>
      one.id === request.id &&
      one.scope === request.scope &&
      (request.scope === "global" ||
        (request.scope === "workspace"
          ? one.workspace === (request.workspace ?? changeWorkspace)
          : one.repository === request.repository)),
  );

/** The workflow with one step remembering the step file it was just saved as, so saving the workflow
 * as a template points to that file while the step still matches it. The same workflow when the step
 * already does, or there is no such step. */
export const withStepFile = (workflow: ChangeWorkflow, stepId: string, file: string): ChangeWorkflow =>
  workflow.steps.some((one) => one.id === stepId && one.step !== file)
    ? { ...workflow, steps: workflow.steps.map((one) => (one.id === stepId ? { ...one, step: file } : one)) }
    : workflow;

/** Why a step is not saved over a step file of the same id without `overwrite`. */
export const stepFileExistsMessage = (id: string): string =>
  `a workflow step "${id}" already exists there: every template that points to it would change — overwrite it, or pick another id`;
