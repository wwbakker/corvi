/** Which workflow templates and workflow steps a change can use, and which file wins a collision —
 * pure, over files already read. The scopes and their precedence are the actions' and subagent
 * profiles' (`@corvi/markdown/scoped`): repository > workspace > global > built-in. */
import { Result } from "effect";

import type { WorkflowFileSource } from "@corvi/contracts/change-workflow";
import { keyOf, mergeScopedFiles, SCOPE_RANK, type ScopedSkipped } from "@corvi/markdown/scoped";
import {
  parseWorkflowDefinition,
  parseWorkflowStepFile,
  type WorkflowDefinition,
  type WorkflowStep,
  type WorkflowStepTemplate,
} from "./model.ts";
import { validateDefinition } from "./validate.ts";

export { keyOf };

/** One file as discovery reads it: its id is the filename without its extension. */
export type WorkflowFileInput = {
  readonly id: string;
  readonly source: WorkflowFileSource;
  readonly origin?: string;
  readonly originLabel?: string;
  readonly text: string;
};

export type DiscoveredWorkflowTemplate = {
  readonly key: string;
  readonly id: string;
  readonly source: WorkflowFileSource;
  readonly sourceLabel?: string;
  readonly definition: WorkflowDefinition;
};

export type DiscoveredWorkflowStep = {
  readonly key: string;
  readonly id: string;
  readonly source: WorkflowFileSource;
  readonly sourceLabel?: string;
  readonly step: WorkflowStepTemplate;
};

export type WorkflowDiscovery = {
  readonly templates: readonly DiscoveredWorkflowTemplate[];
  readonly steps: readonly DiscoveredWorkflowStep[];
  /** Files that did not parse or validate, with their reasons. They never hide the rest. */
  readonly skipped: readonly ScopedSkipped[];
  /** The templates among them: what attaching one by name can say it was skipped for. */
  readonly skippedTemplates: readonly ScopedSkipped[];
};

/** The workflow step file a template's reference names, as the template's scope sees it — or none. */
export type StepLookup = (id: string) => WorkflowStepTemplate | undefined;

/** A template with every referenced step filled in from its workflow step file: the label, kind,
 * halt, phase and instructions are the file's, the id and position the template's, and `step`
 * stays so the template can be written back as references. A reference to a step file the lookup
 * does not know is a reason, and that step keeps its placeholder: the rest still resolves, so an
 * editor can draw it — discovery skips a template with any reason. A step turned off still
 * resolves: off only keeps it out of the toolbox. */
export const resolveTemplate = (
  definition: WorkflowDefinition,
  lookup: StepLookup,
): { readonly value: WorkflowDefinition; readonly reasons: readonly string[] } => {
  const reasons: string[] = [];
  const steps = definition.steps.map((step, index): WorkflowStep => {
    if (step.step === undefined) return step;
    const found = lookup(step.step);
    if (found === undefined) {
      reasons.push(`steps[${index}].step: no workflow step "${step.step}"`);
      return step;
    }
    return {
      id: step.id,
      step: step.step,
      label: found.label,
      kind: found.kind,
      halt: found.halt,
      ...(found.phase === undefined ? {} : { phase: found.phase }),
      instructions: found.instructions.trim(),
      position: step.position,
    };
  });
  return { value: { ...definition, steps }, reasons };
};

/** Whether a workflow's step still says what its workflow step file says: what decides if saving
 * the workflow as a template keeps it as a reference. */
export const matchesStepFile = (step: WorkflowStep, file: WorkflowStepTemplate): boolean =>
  step.label === file.label &&
  step.kind === file.kind &&
  step.halt === file.halt &&
  step.phase === file.phase &&
  step.instructions.trim() === file.instructions.trim();

/** A template parses and is followable, or it is skipped with the reasons. With a lookup its
 * references are resolved too; without one only the structure is checked (a file page, which does
 * not know which step files a change will see).
 *
 * `warnings` are the validator's on a resolved template: worth a look, never a reason to skip it.
 * Without a lookup there are none to give: an unresolved reference parses as an agent step with no
 * instructions, so the warning about one would be said of every reference. */
export const checkTemplateText = (
  text: string,
  id: string,
  lookup?: StepLookup,
):
  | { readonly value: WorkflowDefinition; readonly warnings: readonly string[] }
  | { readonly reasons: readonly string[] } => {
  const parsed = parseWorkflowDefinition(text, id);
  if (Result.isFailure(parsed)) return { reasons: parsed.failure.reasons };
  const resolved =
    lookup === undefined ? { value: parsed.success, reasons: [] } : resolveTemplate(parsed.success, lookup);
  if (resolved.reasons.length > 0) return { reasons: resolved.reasons };
  const check = validateDefinition(resolved.value);
  if (check.errors.length > 0) return { reasons: check.errors };
  return { value: resolved.value, warnings: lookup === undefined ? [] : check.warnings };
};

/** Whether a step file a template reads now, found in scope `found`, would hide one saved in
 * `target`: only a more specific file does — saving under it would leave the template reading the
 * other. A save to the same or a more specific scope is what the template reads next. */
export const hidesSavedStep = (found: WorkflowFileSource, target: WorkflowFileSource): boolean =>
  SCOPE_RANK[found] > SCOPE_RANK[target];

/** A step file that parsed, before precedence: what a template's reference is looked up in. */
type ParsedStepFile = { readonly file: WorkflowFileInput; readonly step: WorkflowStepTemplate };

/** The step file a template's reference reads, by id: the most specific scope's file for the
 * change — but a checkout's template never reads another checkout's file (that file does not
 * travel with it), so for one the order is its own checkout, the workspace, global. With two
 * checkouts carrying the id, a global or workspace template reads the first listed. */
const lookupFor =
  (steps: readonly ParsedStepFile[], template: WorkflowFileInput): StepLookup =>
  (id) => {
    let best: ParsedStepFile | undefined;
    for (const one of steps) {
      if (one.file.id !== id) continue;
      if (
        template.source === "repository" &&
        one.file.source === "repository" &&
        one.file.origin !== template.origin
      )
        continue;
      if (best === undefined || SCOPE_RANK[one.file.source] > SCOPE_RANK[best.file.source]) best = one;
    }
    return best?.step;
  };

export const mergeWorkflowFiles = (input: {
  readonly templates: readonly WorkflowFileInput[];
  readonly steps: readonly WorkflowFileInput[];
}): WorkflowDiscovery => {
  // Steps first: a template's references resolve against them, by the rule `lookupFor` names.
  const steps = mergeScopedFiles<WorkflowFileInput, WorkflowStepTemplate>(input.steps, (file) => {
    const parsed = parseWorkflowStepFile(file.text);
    return Result.isSuccess(parsed) ? { value: parsed.success } : { reasons: parsed.failure.reasons };
  });
  const parsedSteps = input.steps.flatMap((file): ParsedStepFile[] => {
    const parsed = parseWorkflowStepFile(file.text);
    return Result.isSuccess(parsed) ? [{ file, step: parsed.success }] : [];
  });
  const templates = mergeScopedFiles<WorkflowFileInput, WorkflowDefinition>(input.templates, (file) =>
    checkTemplateText(file.text, file.id, lookupFor(parsedSteps, file)),
  );
  return {
    templates: templates.entries.map(({ key, file, value }) => ({
      key,
      id: file.id,
      source: file.source,
      ...((file.originLabel ?? file.origin) ? { sourceLabel: file.originLabel ?? file.origin } : {}),
      definition: value,
    })),
    steps: steps.entries.map(({ key, file, value }) => ({
      key,
      id: file.id,
      source: file.source,
      ...((file.originLabel ?? file.origin) ? { sourceLabel: file.originLabel ?? file.origin } : {}),
      step: value,
    })),
    skipped: [...templates.skipped, ...steps.skipped],
    skippedTemplates: templates.skipped,
  };
};

/** Find one by its key (`global:feature`) or, failing that, its id (`feature`): the most specific
 * scope's file of that id, which is the one discovery kept. */
export const findByKeyOrId = <T extends { readonly key: string; readonly id: string }>(
  entries: readonly T[],
  name: string,
): T | undefined =>
  entries.find((entry) => entry.key === name) ??
  // A shipped file's old key (`builtin:feature`, in a setting written before the copy) names its
  // id: the copy the server made, or whatever more specific file of that id shadows it now.
  entries.find((entry) => entry.id === (name.startsWith("builtin:") ? name.slice("builtin:".length) : name));
