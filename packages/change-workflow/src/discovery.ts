/** Which workflow templates and workflow steps a change can use, and which file wins a collision —
 * pure, over files already read. The scopes and their precedence are the scripts', prompts' and subagent
 * profiles' (`@corvi/markdown/scoped`): repository > workspace > built-in. */
import { Result } from "effect";

import type { WorkflowFileSource } from "@corvi/contracts/change-workflow";
import {
  keyOf,
  mergeScopedFiles,
  resolveReference,
  SCOPE_RANK,
  type ReferenceMatch,
  type ScopedSkipped,
} from "@corvi/markdown/scoped";
import {
  parseWorkflowDefinition,
  parseWorkflowStepFile,
  templateTurnedOff,
  type WorkflowDefinition,
  type WorkflowStep,
  type WorkflowStepTemplate,
} from "./model.ts";
import { expandBlocks, type TemplateLookup } from "./blocks.ts";
import { edgesFrom, validateDefinition } from "./validate.ts";

export { keyOf };

/** One file as discovery reads it: its id is its identity, the path without `.workflow.yaml` or
 * `.step.md`. */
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
  readonly origin?: string;
  /** Present, and false, when the template is turned off (`enabled: false`). */
  readonly enabled?: false;
  readonly sourceLabel?: string;
  /** The graph a change copies: every step reference filled in, every block's steps written out. */
  readonly definition: WorkflowDefinition;
};

export type DiscoveredWorkflowStep = {
  readonly key: string;
  readonly id: string;
  readonly source: WorkflowFileSource;
  readonly origin?: string;
  readonly sourceLabel?: string;
  readonly step: WorkflowStepTemplate;
};

export type WorkflowDiscovery = {
  readonly templates: readonly DiscoveredWorkflowTemplate[];
  readonly steps: readonly DiscoveredWorkflowStep[];
  /** Every template and step that read, the shadowed ones too: what a prefixed reference names. */
  readonly allTemplates: readonly DiscoveredWorkflowTemplate[];
  readonly allSteps: readonly DiscoveredWorkflowStep[];
  /** Files that did not parse or validate, with their reasons. They never hide the rest. */
  readonly skipped: readonly ScopedSkipped[];
  /** The templates among them: what attaching one by name can say it was skipped for. */
  readonly skippedTemplates: readonly ScopedSkipped[];
  /** The keys of every template a `workflow:` block can name: each that parses, a skipped one
   * too (the block then says why it cannot be used). */
  readonly nameableTemplates: readonly string[];
};

/** The workflow step file a template's reference names, as the template's scope sees it — or none. */
export type StepLookup = (id: string) => WorkflowStepTemplate | undefined;

/** A template with every referenced step filled in from its workflow step file: the label, kind,
 * halt, phase, outcomes and instructions are the file's, the id and position the template's, and `step`
 * stays so the template can be written back as references. A reference to a step file the lookup
 * does not know is a reason, and that step keeps its placeholder: the rest still resolves, so an
 * editor can draw it — discovery skips a template with any reason. A step turned off still
 * resolves: off only keeps it out of the toolbox.
 *
 * A block stays one step, named after the template it points to: `expandBlocks` (`./blocks`) writes
 * its steps out. */
export const resolveTemplate = (
  definition: WorkflowDefinition,
  lookup: StepLookup,
  templates: TemplateLookup = () => undefined,
): {
  readonly value: WorkflowDefinition;
  readonly reasons: readonly string[];
  /** Those of `reasons` that say a reference names no file. */
  readonly unresolved: readonly string[];
} => {
  const reasons: string[] = [];
  const unresolved: string[] = [];
  const steps = definition.steps.map((step, index): WorkflowStep => {
    if (step.workflow !== undefined) {
      const source = templates(step.workflow);
      if (source !== undefined && "definition" in source) return { ...step, label: source.definition.label };
      const reason =
        source === undefined
          ? `steps[${index}].workflow: no workflow template "${step.workflow}"`
          : `steps[${index}].workflow: the workflow template "${step.workflow}" cannot be used: ${source.reasons.join("; ")}`;
      reasons.push(reason);
      if (source === undefined) unresolved.push(reason);
      return step;
    }
    if (step.step === undefined) return step;
    const found = lookup(step.step);
    if (found === undefined) {
      const reason = `steps[${index}].step: no workflow step "${step.step}"`;
      reasons.push(reason);
      unresolved.push(reason);
      return step;
    }
    return {
      id: step.id,
      step: step.step,
      ...(step.block === undefined ? {} : { block: step.block }),
      label: found.label,
      kind: found.kind,
      halt: found.halt,
      ...(found.phase === undefined ? {} : { phase: found.phase }),
      ...(found.outcomes === undefined ? {} : { outcomes: found.outcomes }),
      instructions: found.instructions.trim(),
      position: step.position,
    };
  });
  return { value: { ...definition, steps }, reasons, unresolved };
};

const sameOutcomes = (one: readonly string[] | undefined, other: readonly string[]): boolean =>
  one !== undefined && one.length === other.length && one.every((outcome) => other.includes(outcome));

/** Whether a workflow's step still says what its workflow step file says: what decides if saving
 * the workflow as a template keeps it as a reference. Outcomes a file does not list are no difference
 * while the workflow's own edges name them all: the reference reads them back from those. */
export const matchesStepFile = (
  definition: WorkflowDefinition,
  step: WorkflowStep,
  file: WorkflowStepTemplate,
): boolean =>
  step.label === file.label &&
  step.kind === file.kind &&
  step.halt === file.halt &&
  step.phase === file.phase &&
  (file.outcomes === undefined
    ? (step.outcomes ?? []).every((outcome) =>
        edgesFrom(definition, step.id).some((edge) => edge.outcome === outcome),
      )
    : sameOutcomes(step.outcomes, file.outcomes)) &&
  step.instructions.trim() === file.instructions.trim();

export type CheckedTemplate =
  | { readonly value: WorkflowDefinition; readonly warnings: readonly string[] }
  | {
      readonly reasons: readonly string[];
      /** Those of `reasons` that say a reference names no file. */
      readonly unresolved?: readonly string[];
    };

/** A template parses and is followable, or it is skipped with the reasons. With a lookup its
 * references are resolved and its blocks' steps written out too; without one only the structure is
 * checked (a file page, which does not know which files a change will see).
 *
 * `warnings` are the validator's on a resolved template: worth a look, never a reason to skip it.
 * Without a lookup there are none to give: an unresolved reference parses as an agent step with no
 * instructions, so the warning about one would be said of every reference. */
export const checkTemplateText = (
  text: string,
  id: string,
  lookup?: StepLookup,
  templates?: TemplateLookup,
): CheckedTemplate => {
  const parsed = parseWorkflowDefinition(text, id);
  if (Result.isFailure(parsed)) return { reasons: parsed.failure.reasons };
  if (lookup === undefined) {
    const { errors } = validateDefinition(parsed.success);
    return errors.length > 0 ? { reasons: errors } : { value: parsed.success, warnings: [] };
  }
  const resolved = resolveTemplate(parsed.success, lookup, templates);
  if (resolved.reasons.length > 0) return { reasons: resolved.reasons, unresolved: resolved.unresolved };
  // The graph as written first: its mistakes are said in its own step names.
  const written = validateDefinition(resolved.value);
  if (written.errors.length > 0) return { reasons: written.errors };
  const expanded = expandBlocks(resolved.value, templates ?? (() => undefined));
  if (expanded.reasons.length > 0) return { reasons: expanded.reasons };
  const check = validateDefinition(expanded.value);
  if (check.errors.length > 0) return { reasons: check.errors };
  return { value: expanded.value, warnings: check.warnings };
};

/** The files a template's references name, as that template's own scope sees them. */
export type TemplateScope<F> = {
  readonly stepFor: (template: F, id: string) => WorkflowStepTemplate | undefined;
  readonly templateFor: (template: F, id: string) => F | undefined;
};

/** Templates checked with the templates inside them, and the lookup one's blocks are read by. Each
 * inner template reads its references in its own scope; one that contains itself cannot be used, and
 * the reason names the way round. An answer is kept for as long as the resolver is. */
export const makeTemplateResolver = <F extends { readonly id: string; readonly text: string }>(
  scope: TemplateScope<F>,
): {
  readonly check: (template: F) => CheckedTemplate;
  readonly lookupFor: (template: F) => TemplateLookup;
} => {
  const known = new Map<F, CheckedTemplate>();
  const lookupIn =
    (template: F, path: readonly F[]): TemplateLookup =>
    (id) => {
      const inner = scope.templateFor(template, id);
      if (inner === undefined) return undefined;
      const start = path.indexOf(inner);
      if (start !== -1) {
        const round = [...path.slice(start), inner].map((one) => one.id).join(" → ");
        return { reasons: [`it contains itself (${round})`] };
      }
      const checked = checkWithin(inner, path);
      return "value" in checked ? { definition: checked.value } : checked;
    };
  const checkWithin = (template: F, path: readonly F[]): CheckedTemplate => {
    const before = known.get(template);
    if (before !== undefined) return before;
    const checked = checkTemplateText(
      template.text,
      template.id,
      (id) => scope.stepFor(template, id),
      lookupIn(template, [...path, template]),
    );
    known.set(template, checked);
    return checked;
  };
  return {
    check: (template) => checkWithin(template, []),
    lookupFor: (template) => lookupIn(template, [template]),
  };
};

/** Whether a step file a template reads now, found in scope `found`, would hide one saved in
 * `target`: only a more specific file does — saving under it would leave the template reading the
 * other. A save to the same or a more specific scope is what the template reads next. */
export const hidesSavedStep = (found: WorkflowFileSource, target: WorkflowFileSource): boolean =>
  SCOPE_RANK[found] > SCOPE_RANK[target];

/** The file a template's reference reads — a workflow step or another template — by the reference
 * rules: a prefix pins its source, a path or a bare name reads the most specific source that has it.
 * A checkout's template never reads another checkout's file (that file does not travel with it). A
 * bare name two files of one source share names none: the template is skipped with that reason. */
const fileFor = (
  files: readonly WorkflowFileInput[],
  template: WorkflowFileInput,
  id: string,
): WorkflowFileInput | undefined => {
  const match = resolveReference(
    files.map((file) => ({ file })),
    id,
    template,
  );
  return match.kind === "one" ? match.entry.file : undefined;
};

export const mergeWorkflowFiles = (input: {
  readonly templates: readonly WorkflowFileInput[];
  readonly steps: readonly WorkflowFileInput[];
}): WorkflowDiscovery => {
  // Steps first: a template's references resolve against them, by the rule `fileFor` names.
  const steps = mergeScopedFiles<WorkflowFileInput, WorkflowStepTemplate>(input.steps, (file) => {
    const parsed = parseWorkflowStepFile(file.text);
    return Result.isSuccess(parsed) ? { value: parsed.success } : { reasons: parsed.failure.reasons };
  });
  // A reference is looked up among the files that read, before precedence between the scopes.
  const parsedSteps = new Map(
    input.steps.flatMap((file): [WorkflowFileInput, WorkflowStepTemplate][] => {
      const parsed = parseWorkflowStepFile(file.text);
      return Result.isSuccess(parsed) ? [[file, parsed.success]] : [];
    }),
  );
  const stepFiles = [...parsedSteps.keys()];
  const templateFiles = input.templates.filter((file) =>
    Result.isSuccess(parseWorkflowDefinition(file.text, file.id)),
  );
  const resolver = makeTemplateResolver<WorkflowFileInput>({
    stepFor: (template, id) => {
      const file = fileFor(stepFiles, template, id);
      return file === undefined ? undefined : parsedSteps.get(file);
    },
    // With none that reads, the one that does not: it says why, where "none" would be wrong.
    templateFor: (template, id) =>
      fileFor(templateFiles, template, id) ?? fileFor(input.templates, template, id),
  });
  const templates = mergeScopedFiles<WorkflowFileInput, WorkflowDefinition>(input.templates, resolver.check);
  const templateOf = ({
    key,
    file,
    value,
  }: (typeof templates.parsed)[number]): DiscoveredWorkflowTemplate => ({
    key,
    id: file.id,
    source: file.source,
    ...(file.origin === undefined ? {} : { origin: file.origin }),
    ...((file.originLabel ?? file.origin) ? { sourceLabel: file.originLabel ?? file.origin } : {}),
    ...(templateTurnedOff(file.text) ? { enabled: false as const } : {}),
    definition: value,
  });
  const stepOf = ({ key, file, value }: (typeof steps.parsed)[number]): DiscoveredWorkflowStep => ({
    key,
    id: file.id,
    source: file.source,
    ...(file.origin === undefined ? {} : { origin: file.origin }),
    ...((file.originLabel ?? file.origin) ? { sourceLabel: file.originLabel ?? file.origin } : {}),
    step: value,
  });
  return {
    templates: templates.entries.map(templateOf),
    steps: steps.entries.map(stepOf),
    allTemplates: templates.parsed.map(templateOf),
    allSteps: steps.parsed.map(stepOf),
    skipped: [...templates.skipped, ...steps.skipped],
    skippedTemplates: templates.skipped,
    nameableTemplates: templateFiles.map((file) => keyOf(file.source, file.origin, file.id)),
  };
};

/** The template or step a reference names — a key (`workspace:feature`), a path or a bare name —
 * among every one that read. */
export const findWorkflowFile = <
  T extends {
    readonly key: string;
    readonly id: string;
    readonly source: WorkflowFileSource;
    readonly origin?: string;
  },
>(
  entries: readonly T[],
  reference: string,
): ReferenceMatch<T> => {
  const match = resolveReference(
    entries.map((entry) => ({ entry, file: entry })),
    reference,
  );
  switch (match.kind) {
    case "one":
      return { kind: "one", entry: match.entry.entry };
    case "ambiguous":
      return { kind: "ambiguous", entries: match.entries.map((one) => one.entry) };
    case "none":
      return match;
  }
};
