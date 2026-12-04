/** The workflow file vocabulary: a workflow template (`workflow-templates/<id>.yaml`), a change's
 * own workflow (`<change>/workflow.yaml`), and a workflow step (`workflow-steps/<id>.md`).
 *
 * Parsing is pure and total: a text is one well-formed value or a list of reasons it is not, each
 * naming the field it is about, so a log line or the page can say what to fix. Defaults are
 * applied here — a step without `kind` is an agent step, one without `position` is laid out in a
 * column — so a hand-written file can stay short. Structure (a start that exists, edges that
 * point somewhere) is the validator's (`./validate`), not the parser's. */
import { Result } from "effect";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import type {
  ChangeWorkflow,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowEventKind,
  WorkflowHistoryEntry,
  WorkflowPosition,
  WorkflowStatus,
  WorkflowStep,
  WorkflowStepKind,
  WorkflowStepPhase,
} from "@corvi/contracts/change-workflow";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";

export type {
  ChangeWorkflow,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowHistoryEntry,
  WorkflowPosition,
  WorkflowStatus,
  WorkflowStep,
  WorkflowStepKind,
  WorkflowStepPhase,
};

/** Why a text is not a workflow (or a workflow step). Every reason names a field. */
export type InvalidWorkflowFile = {
  readonly reasons: readonly string[];
};

/** A workflow step file: the reusable step a workflow copies when it is dropped in. */
export type WorkflowStepTemplate = {
  readonly label: string;
  readonly kind: WorkflowStepKind;
  readonly halt: boolean;
  readonly phase?: WorkflowStepPhase;
  /** Present, and `false`, only for a step turned off: the library leaves it out. Absent is on. */
  readonly enabled?: false;
  readonly instructions: string;
};

/** The name a change's workflow file has in its directory. */
export const WORKFLOW_FILE = "workflow.yaml";

/** A step id, as edges, the pointer and the CLI name it: one word-shaped name. */
export const STEP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Where an unplaced step lands: a column, one row per step, so a hand-written file without
 * positions still draws as something readable. */
const COLUMN_GAP = 140;
export const defaultPosition = (index: number): WorkflowPosition => ({ x: 0, y: index * COLUMN_GAP });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStepKind = (value: unknown): value is WorkflowStepKind => value === "agent" || value === "user";
const PHASES: readonly WorkflowStepPhase[] = ["Ideation", "Implementation", "Verification", "Blocked"];

/** An optional phase: absent is none, anything else must be one of the working phases. */
const phaseField = (
  fields: Record<string, unknown>,
  where: string,
  reasons: string[],
): { phase?: WorkflowStepPhase } => {
  const raw = fields["phase"];
  if (raw === undefined || raw === null || raw === "") return {};
  if (typeof raw === "string" && (PHASES as readonly string[]).includes(raw))
    return { phase: raw as WorkflowStepPhase };
  reasons.push(`${where}phase: ${PHASES.join(", ")} or none`);
  return {};
};

const STATUSES: readonly WorkflowStatus[] = ["running", "waiting", "finished"];
const isStatus = (value: unknown): value is WorkflowStatus =>
  typeof value === "string" && (STATUSES as readonly string[]).includes(value);
const EVENTS: readonly WorkflowEventKind[] = ["start", "done", "proceed", "jump"];
const isEvent = (value: unknown): value is WorkflowEventKind =>
  typeof value === "string" && (EVENTS as readonly string[]).includes(value);

/** A text field: absent is the default, anything that is not a string is a reason. */
const textField = (
  fields: Record<string, unknown>,
  key: string,
  where: string,
  reasons: string[],
  fallback = "",
): string => {
  const raw = fields[key];
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  reasons.push(`${where}${key}: a string`);
  return fallback;
};

const booleanField = (
  fields: Record<string, unknown>,
  key: string,
  where: string,
  reasons: string[],
): boolean => {
  const raw = fields[key];
  if (raw === undefined || raw === null) return false;
  if (typeof raw === "boolean") return raw;
  reasons.push(`${where}${key}: true or false`);
  return false;
};

const parsePosition = (raw: unknown, index: number, where: string, reasons: string[]): WorkflowPosition => {
  if (raw === undefined || raw === null) return defaultPosition(index);
  // Finite only: YAML's `.nan` and `.inf` are numbers, and JSON would send them as null.
  if (isRecord(raw) && Number.isFinite(raw["x"]) && Number.isFinite(raw["y"])) {
    return { x: raw["x"] as number, y: raw["y"] as number };
  }
  reasons.push(`${where}position: { x: <number>, y: <number> }`);
  return defaultPosition(index);
};

const parseStep = (raw: unknown, index: number, reasons: string[]): WorkflowStep | undefined => {
  const where = `steps[${index}].`;
  if (!isRecord(raw)) {
    reasons.push(`steps[${index}]: a step (id, label, kind, …)`);
    return undefined;
  }
  const id = textField(raw, "id", where, reasons).trim();
  if (id === "") reasons.push(`${where}id: required`);
  else if (!STEP_ID.test(id))
    reasons.push(`${where}id: "${id}" is not a name Corvi can use (letters, digits, . _ -)`);
  const label = textField(raw, "label", where, reasons, id).trim() || id;
  const rawKind = raw["kind"];
  const kind =
    rawKind === undefined || rawKind === null ? "agent" : isStepKind(rawKind) ? rawKind : undefined;
  if (kind === undefined) reasons.push(`${where}kind: agent or user`);
  return {
    id,
    label,
    kind: kind ?? "agent",
    halt: booleanField(raw, "halt", where, reasons),
    ...phaseField(raw, where, reasons),
    instructions: textField(raw, "instructions", where, reasons).trim(),
    position: parsePosition(raw["position"], index, where, reasons),
  };
};

const parseEdge = (raw: unknown, index: number, reasons: string[]): WorkflowEdge | undefined => {
  const where = `edges[${index}].`;
  if (!isRecord(raw)) {
    reasons.push(`edges[${index}]: an edge (from, to, outcome)`);
    return undefined;
  }
  const from = textField(raw, "from", where, reasons).trim();
  const to = textField(raw, "to", where, reasons).trim();
  if (from === "") reasons.push(`${where}from: required`);
  // No `to` is an edge that ends the workflow.
  const outcome = textField(raw, "outcome", where, reasons).trim();
  return { from, ...(to === "" ? {} : { to }), ...(outcome === "" ? {} : { outcome }) };
};

const listField = (fields: Record<string, unknown>, key: string, reasons: string[]): readonly unknown[] => {
  const raw = fields[key];
  if (raw === undefined || raw === null) return [];
  if (Array.isArray(raw)) return raw;
  reasons.push(`${key}: a list`);
  return [];
};

/** The definition fields of a parsed YAML mapping, with the reasons they are not. */
const definitionOf = (
  fields: Record<string, unknown>,
  reasons: string[],
  fallbackLabel: string,
): WorkflowDefinition => {
  const steps = listField(fields, "steps", reasons)
    .map((raw, index) => parseStep(raw, index, reasons))
    .filter((step): step is WorkflowStep => step !== undefined);
  const edges = listField(fields, "edges", reasons)
    .map((raw, index) => parseEdge(raw, index, reasons))
    .filter((edge): edge is WorkflowEdge => edge !== undefined);
  const start = textField(fields, "start", "", reasons).trim() || (steps[0]?.id ?? "");
  return {
    label: textField(fields, "label", "", reasons, fallbackLabel).trim() || fallbackLabel,
    instructions: textField(fields, "instructions", "", reasons).trim(),
    start,
    steps,
    edges,
  };
};

const yamlMapping = (text: string): Result.Result<Record<string, unknown>, InvalidWorkflowFile> => {
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch (error) {
    return Result.fail({
      reasons: [`not YAML: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`],
    });
  }
  if (!isRecord(parsed))
    return Result.fail({ reasons: ["a YAML mapping (label, instructions, start, steps, edges)"] });
  return Result.succeed(parsed);
};

/** Parse a workflow template. `id` is its filename, the label when the file names none. */
export const parseWorkflowDefinition = (
  text: string,
  id = "workflow",
): Result.Result<WorkflowDefinition, InvalidWorkflowFile> => {
  const mapping = yamlMapping(text);
  if (Result.isFailure(mapping)) return Result.fail(mapping.failure);
  const reasons: string[] = [];
  const definition = definitionOf(mapping.success, reasons, id);
  return reasons.length > 0 ? Result.fail({ reasons }) : Result.succeed(definition);
};

const parseHistoryEntry = (
  raw: unknown,
  index: number,
  reasons: string[],
): WorkflowHistoryEntry | undefined => {
  const where = `history[${index}].`;
  if (!isRecord(raw)) {
    reasons.push(`history[${index}]: an entry (event, step, by, at)`);
    return undefined;
  }
  const event = raw["event"];
  if (!isEvent(event)) {
    reasons.push(`${where}event: start, done, proceed or jump`);
    return undefined;
  }
  const by = raw["by"] === "user" ? "user" : raw["by"] === "agent" ? "agent" : undefined;
  if (by === undefined) reasons.push(`${where}by: agent or user`);
  const step = textField(raw, "step", where, reasons);
  const to = textField(raw, "to", where, reasons);
  const outcome = textField(raw, "outcome", where, reasons);
  const note = textField(raw, "note", where, reasons);
  return {
    event,
    step,
    ...(to === "" ? {} : { to }),
    ...(outcome === "" ? {} : { outcome }),
    ...(note === "" ? {} : { note }),
    by: by ?? "agent",
    at: textField(raw, "at", where, reasons),
  };
};

/** Parse a change's own workflow: a definition plus the pointer and the history. A file without
 * a pointer starts at its start step, running — so a template copied by hand is a workflow. */
export const parseChangeWorkflow = (text: string): Result.Result<ChangeWorkflow, InvalidWorkflowFile> => {
  const mapping = yamlMapping(text);
  if (Result.isFailure(mapping)) return Result.fail(mapping.failure);
  const fields = mapping.success;
  const reasons: string[] = [];
  const definition = definitionOf(fields, reasons, "workflow");
  const template = textField(fields, "template", "", reasons).trim();
  const current = textField(fields, "current", "", reasons).trim() || definition.start;
  const rawStatus = fields["status"];
  const status =
    rawStatus === undefined || rawStatus === null ? "running" : isStatus(rawStatus) ? rawStatus : undefined;
  if (status === undefined) reasons.push("status: running, waiting or finished");
  const rawActive = fields["active"];
  if (rawActive !== undefined && rawActive !== null && typeof rawActive !== "boolean") {
    reasons.push("active: true or false");
  }
  const history = listField(fields, "history", reasons)
    .map((raw, index) => parseHistoryEntry(raw, index, reasons))
    .filter((entry): entry is WorkflowHistoryEntry => entry !== undefined);
  if (reasons.length > 0) return Result.fail({ reasons });
  return Result.succeed({
    ...definition,
    ...(template === "" ? {} : { template }),
    current,
    status: status ?? "running",
    active: rawActive !== false,
    history,
  });
};

/** The fields in the order a person reads them: what it is, the graph, then where it stands. */
const definitionDocument = (definition: WorkflowDefinition): Record<string, unknown> => ({
  label: definition.label,
  ...(definition.instructions === "" ? {} : { instructions: definition.instructions }),
  start: definition.start,
  steps: definition.steps.map((step) => ({
    id: step.id,
    label: step.label,
    kind: step.kind,
    ...(step.halt ? { halt: true } : {}),
    ...(step.phase === undefined ? {} : { phase: step.phase }),
    position: { x: Math.round(step.position.x), y: Math.round(step.position.y) },
    ...(step.instructions === "" ? {} : { instructions: step.instructions }),
  })),
  edges: definition.edges.map((edge) => ({
    from: edge.from,
    ...(edge.to === undefined ? {} : { to: edge.to }),
    ...(edge.outcome === undefined ? {} : { outcome: edge.outcome }),
  })),
});

const toYaml = (document: Record<string, unknown>): string =>
  stringifyYaml(document, { lineWidth: 0, blockQuote: "literal" });

/** A workflow template's text. */
export const serializeWorkflowDefinition = (definition: WorkflowDefinition): string =>
  toYaml(definitionDocument(definition));

/** A change's workflow text: the definition, then the pointer and the history. */
export const serializeChangeWorkflow = (workflow: ChangeWorkflow): string =>
  toYaml({
    ...(workflow.template === undefined ? {} : { template: workflow.template }),
    ...definitionDocument(workflow),
    current: workflow.current,
    status: workflow.status,
    ...(workflow.active ? {} : { active: false }),
    history: workflow.history.map((entry) => ({ ...entry })),
  });

/** The definition part of a change's workflow: what "save as template" writes. */
export const definitionOfWorkflow = (workflow: ChangeWorkflow): WorkflowDefinition => ({
  label: workflow.label,
  instructions: workflow.instructions,
  start: workflow.start,
  steps: workflow.steps,
  edges: workflow.edges,
});

/** A workflow step file's text: what "save to catalogue" writes for one step of a workflow. */
export const serializeWorkflowStepFile = (step: WorkflowStepTemplate): string => {
  const body = step.instructions.trim();
  const fields = {
    label: step.label,
    kind: step.kind,
    ...(step.halt ? { halt: true } : {}),
    ...(step.phase === undefined ? {} : { phase: step.phase }),
    ...(step.enabled === false ? { enabled: false } : {}),
  };
  return `---\n${toYaml(fields)}---\n${body === "" ? "" : `${body}\n`}`;
};

/** Parse a workflow step file: Markdown with `label`, `kind`, `halt`, `phase` and `enabled` in the frontmatter and
 * the instructions as the body. Unknown keys are tolerated, like action files. */
export const parseWorkflowStepFile = (
  text: string,
): Result.Result<WorkflowStepTemplate, InvalidWorkflowFile> => {
  const split = splitFrontmatter(text);
  if (!split || !isRecord(split.fields))
    return Result.fail({ reasons: ["missing or unparseable YAML frontmatter"] });
  const fields = split.fields;
  const reasons: string[] = [];
  const label = textField(fields, "label", "", reasons).trim();
  if (label === "") reasons.push("label: required, a string");
  const rawKind = fields["kind"];
  const kind =
    rawKind === undefined || rawKind === null ? "agent" : isStepKind(rawKind) ? rawKind : undefined;
  if (kind === undefined) reasons.push("kind: agent or user");
  const halt = booleanField(fields, "halt", "", reasons);
  const phase = phaseField(fields, "", reasons);
  const rawEnabled = fields["enabled"];
  if (rawEnabled !== undefined && typeof rawEnabled !== "boolean") reasons.push("enabled: a boolean");
  if (reasons.length > 0) return Result.fail({ reasons });
  return Result.succeed({
    label,
    kind: kind ?? "agent",
    halt,
    ...phase,
    ...(rawEnabled === false ? { enabled: false as const } : {}),
    instructions: split.body,
  });
};
