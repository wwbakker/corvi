/** Workflows inside workflows. A workflow template can point to another one with a single step
 * (`workflow: feature`), a block; a change's workflow holds that template's steps instead, each
 * naming the block it came in with. This is the way between the two: expanding a block into its
 * steps, and folding steps that still are their template back into a block.
 *
 * An edge to a block goes to the inner workflow's start. The inner workflow's endings — an edge that
 * ends it, or a step with no way out — follow the block's ways out: all of them its one unnamed way,
 * or each the way named after its outcome; an ending whose outcome no way takes becomes an outcome that
 * is not connected. A block with no way out ends the whole workflow. */
import type { WorkflowBlock, WorkflowDefinition, WorkflowEdge, WorkflowStep } from "./model.ts";
import { edgesFrom, onlyWay, outcomesOf, validateDefinition } from "./validate.ts";

/** The workflow template a block names, its own references and blocks filled in, or why it cannot
 * be used. */
export type BlockSource =
  { readonly definition: WorkflowDefinition } | { readonly reasons: readonly string[] };

/** The template a block's reference names, as the template holding the block sees it; undefined
 * when there is none of that id. */
export type TemplateLookup = (id: string) => BlockSource | undefined;

/** One way a workflow ends: the step, and the outcome it ends with when that has a name. */
export type WorkflowEnding = { readonly step: string; readonly outcome?: string };

export const endingsOf = (definition: WorkflowDefinition): readonly WorkflowEnding[] =>
  definition.steps.flatMap((step): readonly WorkflowEnding[] => {
    const out = edgesFrom(definition, step.id);
    // A step that lists outcomes ends only by the ones connected to the end.
    if (out.length === 0) return step.outcomes === undefined ? [{ step: step.id }] : [];
    return out
      .filter((edge) => edge.to === undefined)
      .map((edge) => ({ step: step.id, ...(edge.outcome === undefined ? {} : { outcome: edge.outcome }) }));
  });

/** The blocks a step is in, outermost first. */
export const blocksAround = (definition: WorkflowDefinition, stepId: string): readonly WorkflowBlock[] => {
  const path: WorkflowBlock[] = [];
  let id = definition.steps.find((step) => step.id === stepId)?.block;
  while (id !== undefined) {
    const block = definition.blocks?.find((one) => one.id === id);
    if (block === undefined || path.includes(block)) break;
    path.unshift(block);
    id = block.block;
  }
  return path;
};

/** A step's label with the blocks it is in (`Feature › Plan`): two blocks can each have a "Plan". */
export const qualifiedLabelOf = (definition: WorkflowDefinition, stepId: string): string =>
  [
    ...blocksAround(definition, stepId).map((block) => block.label),
    definition.steps.find((step) => step.id === stepId)?.label ?? stepId,
  ].join(" › ");

/** Room a drawn block needs around its steps: its name above them, and a margin below. */
const FRAME_TOP = 40;
const FRAME_BOTTOM = 30;

const heightOf = (inner: WorkflowDefinition): { readonly top: number; readonly extra: number } => {
  const rows = inner.steps.map((step) => step.position.y);
  const top = Math.min(...rows);
  return { top, extra: Math.max(...rows) - top + FRAME_TOP + FRAME_BOTTOM };
};

const innerId = (block: string, id: string): string => `${block}.${id}`;

const sourceOf = (lookup: TemplateLookup, id: string): WorkflowDefinition | undefined => {
  const source = lookup(id);
  return source !== undefined && "definition" in source ? source.definition : undefined;
};

/** Why a block's ways out do not fit how its workflow ends: a name it never ends with, or an
 * ending without one, which no named way can take. A block with no way out, or one unnamed, fits any. */
const wayProblems = (
  block: WorkflowStep,
  ways: readonly WorkflowEdge[],
  inner: WorkflowDefinition,
): readonly string[] => {
  if (ways.length === 0 || onlyWay(ways) !== undefined) return [];
  const endings = endingsOf(inner);
  const outcomes = new Set(endings.flatMap((ending) => ending.outcome ?? []));
  const named = new Set(ways.flatMap((way) => way.outcome ?? []));
  const known =
    outcomes.size === 0 ? "" : ` (it ends with ${[...outcomes].map((one) => `"${one}"`).join(", ")})`;
  return [
    ...[...named]
      .filter((name) => !outcomes.has(name))
      .map((name) => `"${block.id}": the workflow "${block.workflow}" never ends with "${name}"${known}`),
    ...endings
      .filter((ending) => ending.outcome === undefined)
      .map(
        (ending) =>
          `"${block.id}": the workflow "${block.workflow}" can end at "${ending.step}" without an outcome, so the block can have only one, unnamed way out`,
      ),
  ];
};

/** A template with each block replaced by its workflow's steps, and the reasons that cannot be done.
 * The lookup answers inner templates already expanded, so one pass is enough. A block the lookup
 * cannot give stays as it is: naming it is `resolveTemplate`'s. */
export const expandBlocks = (
  definition: WorkflowDefinition,
  lookup: TemplateLookup,
  /** Only this block (a step id); the others stay as they are. */
  only?: string,
): { readonly value: WorkflowDefinition; readonly reasons: readonly string[] } => {
  const inners = new Map<string, WorkflowDefinition>();
  for (const step of definition.steps) {
    if (only !== undefined && step.id !== only) continue;
    const inner = step.workflow === undefined ? undefined : sourceOf(lookup, step.workflow);
    if (inner !== undefined) inners.set(step.id, inner);
  }
  if (inners.size === 0) return { value: definition, reasons: [] };

  const entryOf = (id: string): string => {
    const inner = inners.get(id);
    return inner === undefined ? id : innerId(id, inner.start);
  };
  const leadingTo = (to: string | undefined): { to?: string } =>
    to === undefined ? {} : { to: entryOf(to) };
  /** Steps under a block move down by what its steps take up. */
  const lowered = (step: WorkflowStep): number =>
    definition.steps.reduce((y, one) => {
      const inner = inners.get(one.id);
      return inner !== undefined && one.position.y < step.position.y ? y + heightOf(inner).extra : y;
    }, step.position.y);

  const reasons: string[] = [];
  const steps: WorkflowStep[] = [];
  const blocks: WorkflowBlock[] = [...(definition.blocks ?? [])];
  const edges: WorkflowEdge[] = definition.edges
    .filter((edge) => !inners.has(edge.from))
    .map((edge) => ({ ...edge, ...leadingTo(edge.to) }));

  for (const step of definition.steps) {
    const inner = inners.get(step.id);
    const y = lowered(step);
    if (inner === undefined || step.workflow === undefined) {
      steps.push({ ...step, position: { x: step.position.x, y } });
      continue;
    }
    const ways = edgesFrom(definition, step.id);
    reasons.push(...wayProblems(step, ways, inner));
    const only = onlyWay(ways);
    const parent = step.block === undefined ? {} : { block: step.block };
    blocks.push(
      {
        id: step.id,
        workflow: step.workflow,
        label: inner.label,
        instructions: inner.instructions,
        ...parent,
      },
      ...(inner.blocks ?? []).map((block) => ({
        ...block,
        id: innerId(step.id, block.id),
        block: block.block === undefined ? step.id : innerId(step.id, block.block),
      })),
    );
    const { top } = heightOf(inner);
    const startX = inner.steps.find((one) => one.id === inner.start)?.position.x ?? 0;
    /** Whether a way out takes this ending; without any, the whole workflow ends. */
    const taken = (edge: WorkflowEdge): boolean =>
      ways.length === 0 || only !== undefined || ways.some((way) => way.outcome === edge.outcome);
    for (const one of inner.steps) {
      const out = edgesFrom(inner, one.id);
      const open = out.some((edge) => edge.to === undefined && !taken(edge));
      steps.push({
        ...one,
        // An edge that goes nowhere is left out, so the step itself has to say it has that outcome.
        ...(open ? { outcomes: outcomesOf(inner, one) } : {}),
        id: innerId(step.id, one.id),
        block: one.block === undefined ? step.id : innerId(step.id, one.block),
        position: {
          x: step.position.x + one.position.x - startX,
          y: y + FRAME_TOP + one.position.y - top,
        },
      });
      const from = innerId(step.id, one.id);
      for (const edge of out) {
        if (edge.to !== undefined) {
          edges.push({ ...edge, from, to: innerId(step.id, edge.to) });
          continue;
        }
        if (!taken(edge)) continue;
        const way = only ?? ways.find((each) => each.outcome === edge.outcome);
        edges.push({ ...edge, from, ...leadingTo(way?.to) });
      }
      // A step that ended the inner workflow by having no way out now leads where the block does.
      if (out.length === 0 && one.outcomes === undefined && only?.to !== undefined)
        edges.push({ from, to: entryOf(only.to) });
    }
  }
  return {
    value: {
      ...definition,
      start: entryOf(definition.start),
      steps,
      edges,
      ...(blocks.length === 0 ? {} : { blocks }),
    },
    reasons,
  };
};

/** The ids of a block and of every block inside it. */
const withInnerBlocks = (definition: WorkflowDefinition, id: string): ReadonlySet<string> => {
  const inside = new Set([id]);
  let before = 0;
  while (inside.size > before) {
    before = inside.size;
    for (const block of definition.blocks ?? [])
      if (block.block !== undefined && inside.has(block.block)) inside.add(block.id);
  }
  return inside;
};

/** The definition with one block's steps folded into a single step pointing to its template. Only
 * right for steps that still are that template's, which `collapseBlocks` checks. */
const foldBlock = (
  definition: WorkflowDefinition,
  block: WorkflowBlock,
  inner: WorkflowDefinition,
): WorkflowDefinition => {
  const inside = withInnerBlocks(definition, block.id);
  const members = new Set(
    definition.steps
      .filter((step) => step.block !== undefined && inside.has(step.block))
      .map((step) => step.id),
  );
  const entry = innerId(block.id, inner.start);
  const outside = (id: string | undefined): string | undefined =>
    id !== undefined && members.has(id) ? block.id : id;

  const endings = endingsOf(inner);
  const taken = endings.flatMap((ending) => {
    const edge = definition.edges.find(
      (one) => one.from === innerId(block.id, ending.step) && one.outcome === ending.outcome,
    );
    // A named ending without its edge is one no way out takes.
    if (edge === undefined && ending.outcome !== undefined) return [];
    return [{ outcome: ending.outcome, to: outside(edge?.to) }];
  });
  const targets = new Set(taken.map((ending) => ending.to));
  const [target] = targets;
  const ways: readonly WorkflowEdge[] =
    targets.size <= 1 && taken.length === endings.length
      ? target === undefined
        ? []
        : [{ from: block.id, to: target }]
      : [...new Map(taken.map((ending) => [ending.outcome, ending.to]))].map(([outcome, to]) => ({
          from: block.id,
          ...(to === undefined ? {} : { to }),
          ...(outcome === undefined ? {} : { outcome }),
        }));

  const { top, extra } = heightOf(inner);
  const first = definition.steps.find((step) => step.id === entry);
  const startRow = inner.steps.find((step) => step.id === inner.start)?.position.y ?? top;
  const position = {
    x: first?.position.x ?? 0,
    y: (first?.position.y ?? 0) - (startRow - top) - FRAME_TOP,
  };
  const node: WorkflowStep = {
    id: block.id,
    workflow: block.workflow,
    ...(block.block === undefined ? {} : { block: block.block }),
    label: block.label,
    kind: "agent",
    halt: false,
    instructions: "",
    position,
  };
  const { blocks: _blocks, ...rest } = definition;
  const blocks = (definition.blocks ?? []).filter((one) => !inside.has(one.id));
  let placed = false;
  return {
    ...rest,
    start: definition.start === entry ? block.id : definition.start,
    steps: definition.steps.flatMap((step): readonly WorkflowStep[] => {
      if (!members.has(step.id)) {
        // What expanding moved down for the block's steps moves back up.
        const below = step.position.y >= position.y + extra;
        return [below ? { ...step, position: { x: step.position.x, y: step.position.y - extra } } : step];
      }
      if (placed) return [];
      placed = true;
      return [node];
    }),
    edges: [
      ...definition.edges
        .filter((edge) => !members.has(edge.from))
        .map((edge) => (edge.to === entry ? { ...edge, to: block.id } : edge)),
      ...ways,
    ],
    ...(blocks.length === 0 ? {} : { blocks }),
  };
};

/** What a definition says, whatever the order of its lists and where its steps are drawn. */
const contentOf = (definition: WorkflowDefinition): string => {
  const sorted = (rows: readonly (readonly unknown[])[]): readonly string[] =>
    rows.map((row) => JSON.stringify(row.map((value) => value ?? null))).sort();
  return JSON.stringify([
    definition.start,
    sorted(
      definition.steps.map((one) => [
        one.id,
        one.step,
        one.workflow,
        one.block,
        one.label,
        one.kind,
        one.halt,
        one.phase,
        [...(one.outcomes ?? [])].sort(),
        one.instructions.trim(),
      ]),
    ),
    // A step with no way out and one with a single, unnamed ending edge end the workflow alike.
    sorted(
      definition.edges
        .filter((edge) => edge.to !== undefined || edge.outcome !== undefined)
        .map((edge) => [edge.from, edge.to, edge.outcome]),
    ),
    sorted(
      (definition.blocks ?? []).map((one) => [
        one.id,
        one.workflow,
        one.block,
        one.label,
        one.instructions.trim(),
      ]),
    ),
  ]);
};

/** A definition whose blocks' steps are written out, with each block that still says what its
 * template says folded back into a step pointing to it: what saving a change's workflow as a
 * template writes. A block whose steps or connections were edited, or whose template the lookup
 * does not give, stays written out — and a block inside it is tried on its own. */
export const collapseBlocks = (
  definition: WorkflowDefinition,
  lookup: TemplateLookup,
): WorkflowDefinition => {
  const original = contentOf(definition);
  const fold = (current: WorkflowDefinition, parent: string | undefined): WorkflowDefinition =>
    (definition.blocks ?? [])
      .filter((block) => block.block === parent)
      .reduce((folded, block) => {
        const inner = sourceOf(lookup, block.workflow);
        if (inner === undefined || definition.steps.some((step) => step.id === block.id))
          return fold(folded, block.id);
        // Judged on the whole, written-out graph: the folded one has to stand on its own (no edge into
        // the middle of the block) and give it back when expanded.
        const alone = foldBlock(definition, block, inner);
        const again = expandBlocks(alone, () => ({ definition: inner }));
        return validateDefinition(alone).errors.length === 0 &&
          again.reasons.length === 0 &&
          contentOf(again.value) === original
          ? foldBlock(folded, block, inner)
          : fold(folded, block.id);
      }, current);
  return fold(definition, undefined);
};

/** A template's block written out in place: the steps of the template it points to, framed as a
 * block, as a change's workflow holds them. Another block on the same template stays a pointer. */
export const writeOutBlock = (
  definition: WorkflowDefinition,
  stepId: string,
  lookup: TemplateLookup,
): { readonly value: WorkflowDefinition; readonly reasons: readonly string[] } => {
  const step = definition.steps.find((one) => one.id === stepId);
  if (step?.workflow === undefined) return { value: definition, reasons: [`"${stepId}" is not a block`] };
  if (sourceOf(lookup, step.workflow) === undefined)
    return { value: definition, reasons: [`the workflow template "${step.workflow}" cannot be read here`] };
  return expandBlocks(definition, lookup, stepId);
};

/** Why chosen steps' ways out cannot be one block's, as precisely as it can be said: an outcome that
 * leads two ways, or a step that ends the workflow beside ways out that go on. */
const clashOf = (definition: WorkflowDefinition, chosen: ReadonlySet<string>): string => {
  const place = (to: string | undefined): string => (to === undefined ? "the end" : `"${to}"`);
  const exits = definition.edges.filter(
    (edge) => chosen.has(edge.from) && (edge.to === undefined || !chosen.has(edge.to)),
  );
  const byOutcome = new Map<string, Set<string | undefined>>();
  for (const edge of exits) {
    if (edge.outcome === undefined) continue;
    const places = byOutcome.get(edge.outcome) ?? new Set<string | undefined>();
    places.add(edge.to);
    byOutcome.set(edge.outcome, places);
  }
  for (const [outcome, places] of byOutcome)
    if (places.size > 1)
      return `"${outcome}" leads to ${[...places].map(place).join(" and to ")}, and a block's outcome leads one way`;
  const goesOn = exits.find((edge) => edge.to !== undefined);
  const ending = definition.steps.find(
    (step) =>
      chosen.has(step.id) && step.outcomes === undefined && edgesFrom(definition, step.id).length === 0,
  );
  if (goesOn !== undefined && ending !== undefined)
    return `"${ending.id}" ends the workflow while "${goesOn.from}" goes on to ${place(goesOn.to)}: inside a block it would go on too`;
  return "the chosen steps' ways out cannot be one block's: each outcome of a block leads one way, and a step without a way out would follow the block's";
};

/** What `extractBlock` makes: the new template, and the definition with a block pointing to it in
 * place of the chosen steps. */
export type ExtractedBlock = {
  readonly template: WorkflowDefinition;
  readonly definition: WorkflowDefinition;
};

/** Chosen steps of a template made into a template of their own, and a block pointing to it in
 * their place: the inverse of writing a block out. The steps keep their ids in the new template; an
 * edge leaving them ends it there, with its outcome, and the block's ways out lead where those edges
 * did. Refused, with why, when the block would not do what the steps did: expanding it again has to
 * give the same graph back. */
export const extractBlock = (
  definition: WorkflowDefinition,
  stepIds: readonly string[],
  names: { readonly block: string; readonly workflow: string; readonly label: string },
): ExtractedBlock | { readonly reasons: readonly string[] } => {
  const chosen = new Set(stepIds);
  const steps = definition.steps.filter((step) => chosen.has(step.id));
  if (steps.length === 0) return { reasons: ["choose the steps to make a template of"] };
  if (steps.length !== chosen.size) return { reasons: ["a chosen step is not in this workflow"] };
  const { block, workflow, label } = names;
  if (definition.steps.some((step) => step.id === block && !chosen.has(step.id)))
    return { reasons: [`"${block}" is the id of another step`] };
  if ((definition.blocks ?? []).some((one) => one.id === block))
    return { reasons: [`"${block}" is the id of a block already`] };
  if (definition.steps.some((step) => step.workflow === workflow))
    return { reasons: [`this template has a block of "${workflow}" already`] };

  // A block written out here goes along whole, or not at all.
  const moved = new Set<string>();
  for (const one of definition.blocks ?? []) {
    const inside = withInnerBlocks(definition, one.id);
    const members = definition.steps.filter((step) => step.block !== undefined && inside.has(step.block));
    const taken = members.filter((step) => chosen.has(step.id));
    if (taken.length > 0 && taken.length < members.length)
      return { reasons: [`choose all the steps of the block "${one.label}", or none of them`] };
    if (taken.length > 0) moved.add(one.id);
  }

  const entries = new Set(
    definition.edges
      .filter((edge) => !chosen.has(edge.from) && edge.to !== undefined && chosen.has(edge.to))
      .flatMap((edge) => edge.to ?? []),
  );
  if (chosen.has(definition.start)) entries.add(definition.start);
  if (entries.size > 1)
    return {
      reasons: [
        `connections lead into the chosen steps at ${[...entries].map((id) => `"${id}"`).join(" and ")}: a block has one way in`,
      ],
    };
  const [start] = entries;
  if (start === undefined)
    return { reasons: ["no connection leads into the chosen steps: a block needs a way in"] };

  const left = Math.min(...steps.map((step) => step.position.x));
  const top = Math.min(...steps.map((step) => step.position.y));
  const innerBlocks = (definition.blocks ?? []).filter((one) => moved.has(one.id));
  const template: WorkflowDefinition = {
    label,
    instructions: "",
    start,
    steps: steps.map((step) => ({
      ...step,
      position: { x: step.position.x - left, y: step.position.y - top },
    })),
    edges: definition.edges
      .filter((edge) => chosen.has(edge.from))
      .map((edge) =>
        edge.to !== undefined && chosen.has(edge.to)
          ? edge
          : { from: edge.from, ...(edge.outcome === undefined ? {} : { outcome: edge.outcome }) },
      ),
    ...(innerBlocks.length === 0 ? {} : { blocks: innerBlocks }),
  };

  // The chosen steps as a written-out block of that template, which folds as any other.
  const rename = (id: string): string => (chosen.has(id) ? innerId(block, id) : id);
  const renameBlock = (id: string | undefined): string =>
    id === undefined ? block : moved.has(id) ? innerId(block, id) : id;
  const entry: WorkflowBlock = { id: block, workflow, label, instructions: "" };
  const marked: WorkflowDefinition = {
    ...definition,
    start: rename(definition.start),
    steps: definition.steps.map((step) =>
      chosen.has(step.id) ? { ...step, id: rename(step.id), block: renameBlock(step.block) } : step,
    ),
    edges: definition.edges.map((edge) => ({
      ...edge,
      from: rename(edge.from),
      ...(edge.to === undefined ? {} : { to: rename(edge.to) }),
    })),
    blocks: [
      ...(definition.blocks ?? []).map((one) =>
        moved.has(one.id) ? { ...one, id: innerId(block, one.id), block: renameBlock(one.block) } : one,
      ),
      entry,
    ],
  };
  const folded = foldBlock(marked, entry, template);
  const again = expandBlocks(folded, (id) => (id === workflow ? { definition: template } : undefined));
  const errors = [
    ...validateDefinition(template).errors,
    ...validateDefinition(folded).errors,
    ...again.reasons,
  ];
  if (errors.length > 0) return { reasons: errors };
  if (contentOf(again.value) !== contentOf(marked)) return { reasons: [clashOf(definition, chosen)] };
  // Where the chosen steps began, without the frame's room a written-out block has; the steps under
  // them move up by what they took.
  const bottom = Math.max(...steps.map((step) => step.position.y));
  const entryX = steps.find((step) => step.id === start)?.position.x ?? left;
  const placed = folded.steps.map((step): WorkflowStep => {
    if (step.id === block) return { ...step, position: { x: entryX, y: top } };
    const before = definition.steps.find((one) => one.id === step.id)?.position ?? step.position;
    return before.y > bottom
      ? { ...step, position: { x: before.x, y: before.y - (bottom - top) } }
      : { ...step, position: before };
  });
  return { template, definition: { ...folded, steps: placed } };
};
