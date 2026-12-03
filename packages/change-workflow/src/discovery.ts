/** Which workflow templates and workflow steps a change can use, and which file wins a collision —
 * pure, over files already read. The scopes and their precedence are the actions' and subagent
 * profiles' (`@corvi/markdown/scoped`): repository > workspace > global > built-in. */
import { Result } from "effect";

import type { WorkflowFileSource } from "@corvi/contracts/change-workflow";
import { keyOf, mergeScopedFiles, type ScopedSkipped } from "@corvi/markdown/scoped";
import {
  parseWorkflowDefinition,
  parseWorkflowStepFile,
  type WorkflowDefinition,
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
};

/** A template parses and is followable, or it is skipped with the reasons. */
export const checkTemplateText = (
  text: string,
  id: string,
): { readonly value: WorkflowDefinition } | { readonly reasons: readonly string[] } => {
  const parsed = parseWorkflowDefinition(text, id);
  if (Result.isFailure(parsed)) return { reasons: parsed.failure.reasons };
  const check = validateDefinition(parsed.success);
  return check.errors.length > 0 ? { reasons: check.errors } : { value: parsed.success };
};

export const mergeWorkflowFiles = (input: {
  readonly templates: readonly WorkflowFileInput[];
  readonly steps: readonly WorkflowFileInput[];
}): WorkflowDiscovery => {
  const templates = mergeScopedFiles<WorkflowFileInput, WorkflowDefinition>(input.templates, (file) =>
    checkTemplateText(file.text, file.id),
  );
  const steps = mergeScopedFiles<WorkflowFileInput, WorkflowStepTemplate>(input.steps, (file) => {
    const parsed = parseWorkflowStepFile(file.text);
    return Result.isSuccess(parsed) ? { value: parsed.success } : { reasons: parsed.failure.reasons };
  });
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
  };
};

/** Find one by its key (`global:feature`) or, failing that, its id (`feature`): the most specific
 * scope's file of that id, which is the one discovery kept. */
export const findByKeyOrId = <T extends { readonly key: string; readonly id: string }>(
  entries: readonly T[],
  name: string,
): T | undefined =>
  entries.find((entry) => entry.key === name) ??
  // A shipped file's old key (`builtin:feature`, in a setting written before the copy) names the
  // global copy the server made of it.
  (name.startsWith("builtin:")
    ? entries.find((entry) => entry.key === `global:${name.slice(8)}`)
    : undefined) ??
  entries.find((entry) => entry.id === name);
