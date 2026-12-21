/** What an agent reads: the whole workflow once (`workflow show`), and the step it is at
 * (`workflow step`). Plain text, the same for the CLI and MCP — the operations are named as both
 * surfaces spell them (`workflow done` is `corvi workflow done` and the `workflow` tool's `done`).
 *
 * `fill` fills the change's placeholders (`{id}`, `{plan}`, …); the caller owns the facts. */
import { blocksAround } from "./blocks.ts";
import type { ChangeWorkflow, WorkflowBlock, WorkflowStep, WorkflowSubagents } from "./model.ts";
import { arrivalOf, stepOf, visitsOf } from "./transitions.ts";
import { usesCorviSubagents, waysOf } from "./validate.ts";

export type Fill = (text: string) => string;

const indent = (text: string, by = "  "): string =>
  text
    .split("\n")
    .map((line) => (line === "" ? line : `${by}${line}`))
    .join("\n");

const labelOf = (workflow: ChangeWorkflow, id: string): string => stepOf(workflow, id)?.label ?? id;

/** The ways out of a step, one per line: `approved → Commit, PR, checks (commit)`. */
const waysOut = (workflow: ChangeWorkflow, step: WorkflowStep): readonly string[] => {
  const ways = waysOf(workflow, step);
  if (ways.length === 0) return ["(end: finishing it finishes the workflow)"];
  return ways.map(({ outcome, edge }) => {
    const target =
      edge === undefined
        ? "(not connected: the step cannot be finished this way)"
        : edge.to === undefined
          ? "(end of the workflow)"
          : `${labelOf(workflow, edge.to)} (${edge.to})`;
    return `${outcome === undefined ? "" : `${outcome} `}→ ${target}`;
  });
};

/** What an agent is told first about a workflow that is off. */
const OFF_NOTICE = [
  "THIS WORKFLOW IS OFF: the user is working on this change without it. Do not follow it — do not",
  "finish or proceed steps — unless the user asks you to; it can be turned on with `workflow on`.",
];

/** Where the agent delegates, in the overview. A pane keeps the tools it was opened with, so one
 * opened under another setting may lack what this names: each line also says what works there. */
const DELEGATION: Readonly<Record<WorkflowSubagents, readonly string[]>> = {
  corvi: [
    "Delegate work to Corvi's subagents (the `subagent` tool, or `corvi subagent` in a shell), not to",
    "your harness's own.",
  ],
  harness: [
    "Delegate work to your harness's own subagents, not to Corvi's. Only if yours are missing or refused",
    "(this window was opened under another setting), use `corvi subagent` in a shell instead.",
  ],
  none: ["Do not delegate work to subagents, neither Corvi's nor your harness's own: do it yourself."],
};

/** What a step that names Corvi's subagents means in a workflow that does not use them. */
const INSTEAD_OF_CORVI_SUBAGENTS: Readonly<Record<Exclude<WorkflowSubagents, "corvi">, readonly string[]>> = {
  harness: [
    "This workflow delegates to your harness's own subagents. Where the instructions below use a Corvi",
    "subagent (`corvi subagent …`, its profiles), give the same task to one of your harness's own.",
  ],
  none: [
    "This workflow uses no subagents. Where the instructions below hand work to one, do that part",
    "yourself, even where they say not to; for a review, read the whole diff again with fresh eyes.",
  ],
};

const insteadOfCorviSubagents = (workflow: ChangeWorkflow, step: WorkflowStep): readonly string[] =>
  workflow.subagents === undefined || workflow.subagents === "corvi" || !usesCorviSubagents(step)
    ? []
    : ["", ...INSTEAD_OF_CORVI_SUBAGENTS[workflow.subagents]];

const statusLine = (workflow: ChangeWorkflow): string => {
  const current = labelOf(workflow, workflow.current);
  if (!workflow.active) return `Off, at "${current}" (${workflow.current}, ${workflow.status}).`;
  switch (workflow.status) {
    case "running":
      return `At "${current}" (${workflow.current}), running.`;
    case "waiting":
      return `Halted before "${current}" (${workflow.current}): waiting for the user to say continue.`;
    case "finished":
      return `Finished (last step "${current}").`;
  }
};

/** A block in the overview: what it is, and the instructions that apply to its steps. */
const blockLines = (block: WorkflowBlock, fill: Fill): readonly string[] => [
  `  ${block.id}: "${block.label}" (from template ${block.workflow}${block.block === undefined ? "" : `, in block ${block.block}`})`,
  ...(block.instructions === "" ? [] : [indent(fill(block.instructions), "      ")]),
];

/** The whole workflow, read once: its own instructions, every step and its ways out, and where
 * it stands. The steps' instructions are left to `workflow step`, which reads them on arrival. */
export const renderWorkflowOverview = (workflow: ChangeWorkflow, fill: Fill): string => {
  const lines: string[] = [
    `Workflow "${workflow.label}"${workflow.template === undefined ? "" : ` (from template ${workflow.template})`}`,
  ];
  if (!workflow.active) lines.unshift(...OFF_NOTICE, "");
  lines.push(statusLine(workflow), "");
  if (workflow.instructions !== "") {
    lines.push("Workflow instructions (they apply to every step):", indent(fill(workflow.instructions)), "");
  }
  const blocks = workflow.blocks ?? [];
  if (blocks.length > 0) {
    lines.push(
      "Blocks (workflows inside this one; what a block says applies to each of its steps):",
      ...blocks.flatMap((block) => blockLines(block, fill)),
      "",
    );
  }
  lines.push("Steps:");
  for (const step of workflow.steps) {
    const marks = [
      step.kind === "user" ? "user step" : "agent step",
      ...(step.block === undefined ? [] : [`in block ${step.block}`]),
      ...(step.id === workflow.start ? ["start"] : []),
      ...(step.halt ? ["halts before entering"] : []),
      ...(step.phase === undefined ? [] : [`puts the change in ${step.phase}`]),
    ];
    const visits = visitsOf(workflow, step.id);
    const pointer = step.id === workflow.current ? "> " : "  ";
    lines.push(
      `${pointer}${step.id}: "${step.label}" (${marks.join(", ")})${visits > 0 ? ` — done ${visits}×` : ""}`,
      ...waysOut(workflow, step).map((line) => `      ${line}`),
    );
  }
  lines.push(
    "",
    "How to follow it: read the step you are at with `workflow step`, and finish it with",
    "`workflow done` (naming the outcome when it has several ways out, with an optional note).",
    "`workflow done` and `workflow proceed` answer with the step they lead to: no need to read it",
    "again. When a step is halted, stop and wait for the user; when they say continue, call",
    "`workflow proceed`. A user step is the user's to finish: stop and wait.",
    ...(workflow.questions === "corvi"
      ? [
          "Ask the user through Corvi's inbox (`inbox ask`, or `corvi inbox ask` in a shell), never in",
          "the terminal: nobody is watching it. Give each question your recommendation and continue on it,",
          "unless the step says to stop for the user: then ask with `wait` on the question, and stop.",
        ]
      : []),
    ...(workflow.subagents === undefined ? [] : DELEGATION[workflow.subagents]),
  );
  return lines.join("\n");
};

/** A script that sets the change's new worktrees up and has not ended well: still running, or failed
 * (without an exit code when it was stopped). */
export type UnfinishedSetup = {
  readonly label: string;
  readonly window: string;
  readonly state: { readonly _tag: "Running" } | { readonly _tag: "Failed"; readonly exitCode?: number };
};

/** What the agent must know about its worktrees before it works in them. */
const setupLines = (setup: readonly UnfinishedSetup[]): readonly string[] => {
  const running = setup.filter(({ state }) => state._tag === "Running");
  const failed = setup.flatMap(({ label, window, state }) =>
    state._tag === "Failed" ? [{ label, window, exitCode: state.exitCode }] : [],
  );
  return [
    ...(running.length === 0
      ? []
      : [
          "",
          "The change's new worktrees are still being set up:",
          ...running.map(({ label, window }) => `  "${label}" is running in window ${window}`),
          "Do not run the same setup a second time beside it. Start on what does not need it, and before",
          "you use what it installs (dependencies, tools), wait until it has ended: `workflow step` no",
          "longer says this then, and `corvi terminal screen --window <window>` shows how far it is.",
        ]),
    ...(failed.length === 0
      ? []
      : [
          "",
          "Setting up the change's new worktrees did not succeed:",
          ...failed.map(({ label, window, exitCode }) =>
            exitCode === undefined
              ? `  "${label}" was stopped`
              : `  "${label}" failed with exit code ${exitCode} (window ${window})`,
          ),
          ...(failed.some(({ exitCode }) => exitCode !== undefined)
            ? ["`corvi terminal screen --window <window>` shows a failed one's output."]
            : []),
          "Set the worktree up yourself before you rely on it.",
        ]),
  ];
};

/** The step the workflow is at, read on arrival: its instructions, its ways out, the note that
 * brought it here, and the setup of the change's worktrees while that is not done. Ends with a pointer back to the overview, for the workflow's own
 * instructions. */
export const renderWorkflowStep = (
  workflow: ChangeWorkflow,
  fill: Fill,
  setup: readonly UnfinishedSetup[] = [],
): string => {
  const step = stepOf(workflow, workflow.current);
  if (step === undefined) return `The current step "${workflow.current}" is not in the workflow.`;
  const lines: string[] = [`Current step: "${step.label}" (${step.id}, ${step.kind} step)`];
  if (!workflow.active) {
    lines.unshift(...OFF_NOTICE, "");
    lines.push("", "Workflow overview: `workflow show`.");
    return lines.join("\n");
  }
  const arrival = arrivalOf(workflow);
  if (arrival !== undefined) {
    const from = `Arrived from "${labelOf(workflow, arrival.step)}"${arrival.outcome === undefined ? "" : ` via ${arrival.outcome}`}`;
    lines.push(arrival.note === undefined ? `${from}.` : `${from}: ${arrival.note}`);
  }
  if (workflow.status === "finished") {
    lines.push("", "The workflow is finished. Nothing more to do in it.");
    return lines.join("\n");
  }
  if (workflow.status === "waiting") {
    lines.push(
      "",
      "HALTED: the workflow stops before this step. Stop and wait for the user. When they say",
      "continue, call `workflow proceed`: it answers with this step's instructions.",
    );
    return lines.join("\n");
  }
  lines.push(...setupLines(setup));
  for (const block of blocksAround(workflow, step.id)) {
    if (block.instructions === "") continue;
    lines.push("", `Instructions for every step of "${block.label}":`, indent(fill(block.instructions)));
  }
  lines.push(...insteadOfCorviSubagents(workflow, step));
  lines.push("", "Instructions:", step.instructions === "" ? "  (none)" : indent(fill(step.instructions)));
  lines.push("", "Ways out:", ...waysOut(workflow, step).map((line) => `  ${line}`));
  lines.push(
    "",
    step.kind === "user"
      ? "This is a user step: only the user can finish it. Stop and wait for them."
      : `When it is done: \`workflow done\`${waysOf(workflow, step).length > 1 ? " with one of the outcomes above" : ""}, optionally with a note.`,
    "Workflow instructions (for every step): `workflow show`.",
  );
  return lines.join("\n");
};
