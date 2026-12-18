/** The workflow file vocabulary: a workflow template (`<name>.workflow.yaml`), a change's own
 * workflow (`<change>/workflow.yaml`), and a workflow step (`<name>.step.md`).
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
  WorkflowBlock,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowEventKind,
  WorkflowHistoryEntry,
  WorkflowPosition,
  WorkflowQuestions,
  WorkflowStatus,
  WorkflowStep,
  WorkflowStepKind,
  WorkflowStepPhase,
  WorkflowSubagents,
} from "@corvi/contracts/change-workflow";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import { parseReference } from "@corvi/markdown/scoped";

export type {
  ChangeWorkflow,
  WorkflowBlock,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowHistoryEntry,
  WorkflowPosition,
  WorkflowQuestions,
  WorkflowStatus,
  WorkflowStep,
  WorkflowStepKind,
  WorkflowStepPhase,
  WorkflowSubagents,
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
  /** The results the step can finish with; absent when it lists none. */
  readonly outcomes?: readonly string[];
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

/** The outcomes a step lists: names, each once. An empty list is none. */
const outcomesField = (
  fields: Record<string, unknown>,
  where: string,
  reasons: string[],
): { outcomes?: readonly string[] } => {
  const raw = fields["outcomes"];
  if (raw === undefined || raw === null) return {};
  if (!Array.isArray(raw) || !raw.every((one) => typeof one === "string" && one.trim() !== "")) {
    reasons.push(`${where}outcomes: a list of names`);
    return {};
  }
  const outcomes = raw.map((one: string) => one.trim());
  const twice = outcomes.find((one, index) => outcomes.indexOf(one) !== index);
  if (twice !== undefined) reasons.push(`${where}outcomes: "${twice}" is listed twice`);
  return outcomes.length === 0 ? {} : { outcomes };
};

/** Where questions go: absent is the harness's own way, which is left out of the value too. */
const questionsField = (
  fields: Record<string, unknown>,
  reasons: string[],
): { questions?: WorkflowQuestions } => {
  const raw = fields["questions"];
  if (raw === undefined || raw === null || raw === "" || raw === "harness") return {};
  if (raw === "corvi") return { questions: "corvi" };
  reasons.push("questions: corvi or harness");
  return {};
};

/** Where a workflow's agent asks its questions: what the file says, or the harness's own way. */
export const questionsOf = (definition: Pick<WorkflowDefinition, "questions">): WorkflowQuestions =>
  definition.questions ?? "harness";

/** Where work is delegated: absent leaves the agent both ways, so every value is kept. */
const subagentsField = (
  fields: Record<string, unknown>,
  reasons: string[],
): { subagents?: WorkflowSubagents } => {
  const raw = fields["subagents"];
  if (raw === undefined || raw === null || raw === "") return {};
  if (raw === "corvi" || raw === "harness" || raw === "none") return { subagents: raw };
  reasons.push("subagents: corvi, harness or none");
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

/** What a file is: a template, where `step` is a reference, or a change's workflow, where it is
 * where the copy came from. */
type FileRole = "template" | "workflow";

/** The fields a template step takes from the file it points to, and so may not set itself. */
const REFERENCED_FIELDS = ["label", "kind", "halt", "phase", "outcomes", "instructions"] as const;

/** A name a file can be found by: a step id or a workflow step id. */
const nameField = (
  fields: Record<string, unknown>,
  key: string,
  where: string,
  reasons: string[],
): string => {
  const name = textField(fields, key, where, reasons).trim();
  if (name !== "" && !STEP_ID.test(name))
    reasons.push(`${where}${key}: "${name}" is not a name Corvi can use (letters, digits, . _ -)`);
  return name;
};

/** Whether a reference to a file is one Corvi can read: a bare name, a path of names, or either
 * after a source prefix (`workspace:team/plan`). A name is any the file API lets a file have
 * (`Code review`), not only a step id: a rename must be able to write the reference to the file it
 * renamed. What it cannot be is empty, padded, `.` or `..`, or hold a `:` past the prefix. */
export const isFileReference = (reference: string): boolean => {
  const parsed = parseReference(reference);
  if (parsed.rest.includes(":") || (parsed.form !== "prefixed" && reference.includes(":"))) return false;
  return parsed.rest
    .split("/")
    .every((segment) => segment !== "" && segment === segment.trim() && segment !== "." && segment !== "..");
};

/** A reference to a step file or a workflow template: a name, a path or a key. */
const referenceField = (
  fields: Record<string, unknown>,
  key: string,
  where: string,
  reasons: string[],
): string => {
  const reference = textField(fields, key, where, reasons).trim();
  if (reference !== "" && !isFileReference(reference))
    reasons.push(`${where}${key}: "${reference}" does not name a file (a name, a path of names, or a key)`);
  return reference;
};

const parseStep = (
  raw: unknown,
  index: number,
  reasons: string[],
  role: FileRole,
): WorkflowStep | undefined => {
  const where = `steps[${index}].`;
  if (!isRecord(raw)) {
    reasons.push(`steps[${index}]: a step (id, label, kind, …)`);
    return undefined;
  }
  const id = nameField(raw, "id", where, reasons);
  if (id === "") reasons.push(`${where}id: required`);
  const reference = referenceField(raw, "step", where, reasons);
  const workflow = referenceField(raw, "workflow", where, reasons);
  const blockName = nameField(raw, "block", where, reasons);
  const block = blockName === "" ? {} : { block: blockName };
  if (workflow !== "" && role === "workflow")
    reasons.push(
      `${where}workflow: only a workflow template points to another one; a change's workflow holds its steps`,
    );
  if (workflow !== "" && reference !== "")
    reasons.push(
      `steps[${index}]: step or workflow, not both (a workflow step, or a whole workflow template)`,
    );
  if ((reference !== "" || workflow !== "") && role === "template") {
    // A reference is the file's it points to: its content is filled in when the template is resolved.
    const [field, source] =
      workflow === ""
        ? ["step", `workflow step "${reference}"`]
        : ["workflow", `workflow template "${workflow}"`];
    for (const key of REFERENCED_FIELDS) {
      if (raw[key] !== undefined && raw[key] !== null)
        reasons.push(`${where}${key}: not allowed with ${field} (it comes from the ${source})`);
    }
    return {
      id,
      ...(workflow === "" ? { step: reference } : { workflow }),
      ...block,
      label: workflow === "" ? reference : workflow,
      kind: "agent",
      halt: false,
      instructions: "",
      position: parsePosition(raw["position"], index, where, reasons),
    };
  }
  if (
    reference !== "" &&
    (raw["label"] === undefined || raw["label"] === null) &&
    (raw["instructions"] === undefined || raw["instructions"] === null)
  ) {
    // A change's workflow is the whole copy: a template's bare reference here would be an empty step.
    reasons.push(
      `steps[${index}]: a change's workflow holds the whole step (label, instructions): "step: ${reference}" alone is a template's reference`,
    );
  }
  const label = textField(raw, "label", where, reasons, id).trim() || id;
  const rawKind = raw["kind"];
  const kind =
    rawKind === undefined || rawKind === null ? "agent" : isStepKind(rawKind) ? rawKind : undefined;
  if (kind === undefined) reasons.push(`${where}kind: agent or user`);
  return {
    id,
    ...(reference === "" ? {} : { step: reference }),
    ...block,
    label,
    kind: kind ?? "agent",
    halt: booleanField(raw, "halt", where, reasons),
    ...phaseField(raw, where, reasons),
    ...outcomesField(raw, where, reasons),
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

const parseBlock = (raw: unknown, index: number, reasons: string[]): WorkflowBlock | undefined => {
  const where = `blocks[${index}].`;
  if (!isRecord(raw)) {
    reasons.push(`blocks[${index}]: a block (id, workflow, label, instructions)`);
    return undefined;
  }
  const id = nameField(raw, "id", where, reasons);
  const workflow = referenceField(raw, "workflow", where, reasons);
  const block = nameField(raw, "block", where, reasons);
  if (id === "") reasons.push(`${where}id: required`);
  if (workflow === "") reasons.push(`${where}workflow: required`);
  return {
    id,
    workflow,
    label: textField(raw, "label", where, reasons, id).trim() || id,
    instructions: textField(raw, "instructions", where, reasons).trim(),
    ...(block === "" ? {} : { block }),
  };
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
  role: FileRole,
): WorkflowDefinition => {
  const steps = listField(fields, "steps", reasons)
    .map((raw, index) => parseStep(raw, index, reasons, role))
    .filter((step): step is WorkflowStep => step !== undefined);
  const edges = listField(fields, "edges", reasons)
    .map((raw, index) => parseEdge(raw, index, reasons))
    .filter((edge): edge is WorkflowEdge => edge !== undefined);
  const blocks = listField(fields, "blocks", reasons)
    .map((raw, index) => parseBlock(raw, index, reasons))
    .filter((block): block is WorkflowBlock => block !== undefined);
  const start = textField(fields, "start", "", reasons).trim() || (steps[0]?.id ?? "");
  return {
    label: textField(fields, "label", "", reasons, fallbackLabel).trim() || fallbackLabel,
    instructions: textField(fields, "instructions", "", reasons).trim(),
    ...questionsField(fields, reasons),
    ...subagentsField(fields, reasons),
    start,
    steps,
    edges,
    ...(blocks.length === 0 ? {} : { blocks }),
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
    return Result.fail({
      reasons: ["a YAML mapping (label, instructions, questions, subagents, start, steps, edges)"],
    });
  return Result.succeed(parsed);
};

/** Parse a workflow template. `id` is its filename, the label when the file names none. A step
 * that references a workflow step (`step: plan`) or a whole template (`workflow: feature`) comes
 * back with only its id, reference and position real: `resolveTemplate` (`./discovery`) fills in the
 * rest from that file. */
export const parseWorkflowDefinition = (
  text: string,
  id = "workflow",
): Result.Result<WorkflowDefinition, InvalidWorkflowFile> => {
  const mapping = yamlMapping(text);
  if (Result.isFailure(mapping)) return Result.fail(mapping.failure);
  const reasons: string[] = [];
  const definition = definitionOf(mapping.success, reasons, id, "template");
  return reasons.length > 0 ? Result.fail({ reasons }) : Result.succeed(definition);
};

/** Whether a workflow template is turned off: `enabled: false` at its top. An off template is not
 * offered (the wizard, the attach menu, a bare-name attach); it still shadows the less specific
 * files of its identity, and a change copied from it keeps its copy. Anything else is on. */
export const templateTurnedOff = (text: string): boolean => {
  const mapping = yamlMapping(text);
  return Result.isSuccess(mapping) && mapping.success["enabled"] === false;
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
  const definition = definitionOf(fields, reasons, "workflow", "workflow");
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

const positionDocument = (position: WorkflowPosition): WorkflowPosition => ({
  x: Math.round(position.x),
  y: Math.round(position.y),
});

const stepDocument = (step: WorkflowStep): Record<string, unknown> => ({
  id: step.id,
  ...(step.step === undefined ? {} : { step: step.step }),
  ...(step.block === undefined ? {} : { block: step.block }),
  label: step.label,
  kind: step.kind,
  ...(step.halt ? { halt: true } : {}),
  ...(step.phase === undefined ? {} : { phase: step.phase }),
  ...(step.outcomes === undefined ? {} : { outcomes: step.outcomes }),
  position: positionDocument(step.position),
  ...(step.instructions === "" ? {} : { instructions: step.instructions }),
});

/** A template's step that points to a file: what the template itself says of it. */
const referenceDocument = (step: WorkflowStep): Record<string, unknown> => ({
  id: step.id,
  ...(step.workflow === undefined ? { step: step.step } : { workflow: step.workflow }),
  ...(step.block === undefined ? {} : { block: step.block }),
  position: positionDocument(step.position),
});

/** The blocks that still hold a step, directly or through a block inside them. */
const blocksInUse = (definition: WorkflowDefinition): readonly WorkflowBlock[] => {
  const blocks = definition.blocks ?? [];
  const used = new Set<string>();
  const queue = definition.steps.map((step) => step.block);
  while (queue.length > 0) {
    const id = queue.shift();
    if (id === undefined || used.has(id)) continue;
    used.add(id);
    queue.push(blocks.find((block) => block.id === id)?.block);
  }
  return blocks.filter((block) => used.has(block.id));
};

const blocksDocument = (definition: WorkflowDefinition): Record<string, unknown> => {
  const blocks = blocksInUse(definition);
  if (blocks.length === 0) return {};
  return {
    blocks: blocks.map(({ id, workflow, block, label, instructions }) => ({
      id,
      workflow,
      ...(block === undefined ? {} : { block }),
      label,
      ...(instructions === "" ? {} : { instructions }),
    })),
  };
};

/** The fields in the order a person reads them: what it is, the graph, then where it stands. In a
 * template a referenced step is only its id, reference and position; in a change's workflow it is
 * the whole copy, with where it came from. */
const definitionDocument = (definition: WorkflowDefinition, role: FileRole): Record<string, unknown> => ({
  label: definition.label,
  ...(definition.instructions === "" ? {} : { instructions: definition.instructions }),
  ...(questionsOf(definition) === "corvi" ? { questions: "corvi" } : {}),
  ...(definition.subagents === undefined ? {} : { subagents: definition.subagents }),
  start: definition.start,
  steps: definition.steps.map((step) =>
    role === "template" && (step.step !== undefined || step.workflow !== undefined)
      ? referenceDocument(step)
      : stepDocument(step),
  ),
  edges: definition.edges.map((edge) => ({
    from: edge.from,
    ...(edge.to === undefined ? {} : { to: edge.to }),
    ...(edge.outcome === undefined ? {} : { outcome: edge.outcome }),
  })),
  ...blocksDocument(definition),
});

const toYaml = (document: Record<string, unknown>): string =>
  stringifyYaml(document, { lineWidth: 0, blockQuote: "literal" });

/** A workflow template's text. */
export const serializeWorkflowDefinition = (definition: WorkflowDefinition): string =>
  toYaml(definitionDocument(definition, "template"));

/** A change's workflow text: the definition, then the pointer and the history. */
export const serializeChangeWorkflow = (workflow: ChangeWorkflow): string =>
  toYaml({
    ...(workflow.template === undefined ? {} : { template: workflow.template }),
    ...definitionDocument(workflow, "workflow"),
    current: workflow.current,
    status: workflow.status,
    ...(workflow.active ? {} : { active: false }),
    history: workflow.history.map((entry) => ({ ...entry })),
  });

/** The definition part of a change's workflow: what "save as template" writes. */
export const definitionOfWorkflow = (workflow: ChangeWorkflow): WorkflowDefinition => ({
  label: workflow.label,
  instructions: workflow.instructions,
  ...(workflow.questions === undefined ? {} : { questions: workflow.questions }),
  ...(workflow.subagents === undefined ? {} : { subagents: workflow.subagents }),
  start: workflow.start,
  steps: workflow.steps,
  edges: workflow.edges,
  ...(workflow.blocks === undefined ? {} : { blocks: workflow.blocks }),
});

/** A workflow step file's text: what "save to catalogue" writes for one step of a workflow. */
export const serializeWorkflowStepFile = (step: WorkflowStepTemplate): string => {
  const body = step.instructions.trim();
  const fields = {
    label: step.label,
    kind: step.kind,
    ...(step.halt ? { halt: true } : {}),
    ...(step.phase === undefined ? {} : { phase: step.phase }),
    ...(step.outcomes === undefined ? {} : { outcomes: step.outcomes }),
    ...(step.enabled === false ? { enabled: false } : {}),
  };
  return `---\n${toYaml(fields)}---\n${body === "" ? "" : `${body}\n`}`;
};

/** Parse a workflow step file: Markdown with `label`, `kind`, `halt`, `phase`, `outcomes` and `enabled`
 * in the frontmatter and the instructions as the body. Unknown keys are tolerated, like script and prompt files. */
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
  const outcomes = outcomesField(fields, "", reasons);
  const rawEnabled = fields["enabled"];
  if (rawEnabled !== undefined && typeof rawEnabled !== "boolean") reasons.push("enabled: a boolean");
  if (reasons.length > 0) return Result.fail({ reasons });
  return Result.succeed({
    label,
    kind: kind ?? "agent",
    halt,
    ...phase,
    ...outcomes,
    ...(rawEnabled === false ? { enabled: false as const } : {}),
    instructions: split.body,
  });
};
