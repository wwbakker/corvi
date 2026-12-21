/** The inspectors other than a step's: a toolbox entry, a block, a connection, and the workflow itself. */
import type { JSX } from "react";

import type {
  WorkflowBlock,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowStepTemplateDto,
  WorkflowTemplateSummaryDto,
} from "@corvi/contracts/change-workflow";
import type { WorkflowSubagents } from "@corvi/change-workflow/model";
import { edgesFrom } from "@corvi/change-workflow/validate";
import { TrashIcon } from "../app-root/ui/icons.tsx";
import { CommitField } from "./CommitField.tsx";
import { PhaseSelect, WorkflowContents } from "./StepInspector.tsx";
import { OutcomeSelect, anyOutcome } from "./WorkflowOutcomes.tsx";
import { withBlock } from "./graph.ts";

/** A workflow a template can have as a block, its own references and blocks filled in. */
export type WorkflowTool = WorkflowTemplateSummaryDto & { readonly definition: WorkflowDefinition };

/** Where the agent may be told to delegate. Saying nothing leaves it both ways. */
const SUBAGENT_CHOICES: readonly {
  readonly value: WorkflowSubagents;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    value: "corvi",
    label: "Corvi's only",
    hint: "The agent delegates through Corvi's subagent tool. A harness that can turn its own subagents off has them off; the others keep theirs and are told not to use them. Applies to agents started from now on.",
  },
  {
    value: "harness",
    label: "The harness's own only",
    hint: "The agent is not offered Corvi's subagent tool and delegates the way its harness does. Applies to agents started from now on.",
  },
  {
    value: "none",
    label: "None",
    hint: "The agent does all the work itself: it is not offered Corvi's subagent tool, and a harness that can turn its own subagents off has them off. The others keep theirs and are told not to use them. Applies to agents started from now on.",
  },
];

/** A toolbox entry, read before it is used: what dragging it onto the canvas would add. */
export function ToolPreview({
  tool,
  readOnly,
  references,
}: {
  tool: WorkflowStepTemplateDto;
  readOnly: boolean;
  references: boolean;
}): JSX.Element {
  return (
    <section className="workflow-tool-preview">
      <h4>{tool.label}</h4>
      <p className="hint">
        {tool.key}
        {tool.sourceLabel ? ` (${tool.sourceLabel})` : ""}
        {readOnly
          ? ""
          : references
            ? " — drag it onto the canvas to add it: the template points to this step file."
            : " — drag it onto the canvas to add a copy, then edit the copy."}
      </p>
      <label>
        Who finishes it
        <select value={tool.kind} disabled>
          <option value="agent">the agent or the user</option>
          <option value="user">only the user</option>
        </select>
      </label>
      <label className="check">
        <input type="checkbox" checked={tool.halt} disabled readOnly />
        Halt before this step: wait for the user to say continue
      </label>
      <PhaseSelect value={tool.phase} disabled />
      {tool.outcomes !== undefined && (
        <p className="hint">
          Outcomes: <code>{tool.outcomes.join(", ")}</code>
        </p>
      )}
      <label>
        Instructions
        <textarea
          aria-label="workflow step instructions"
          value={tool.instructions}
          rows={20}
          disabled
          readOnly
        />
      </label>
    </section>
  );
}

/** A workflow in the toolbox, read before it is dropped as a block. */
export function TemplatePreview({ workflow }: { workflow: WorkflowTool }): JSX.Element {
  return (
    <section className="workflow-tool-preview">
      <h4>{workflow.label}</h4>
      <p className="hint">
        {workflow.key}
        {workflow.sourceLabel ? ` (${workflow.sourceLabel})` : ""} — drag it onto the canvas to add it as a
        block: this template points to that one.
      </p>
      <WorkflowContents definition={workflow.definition} />
    </section>
  );
}

/** A block's frame: its name, and the instructions for each of its steps. */
export function BlockInspector({
  block,
  definition,
  readOnly,
  onChange,
  onOpenTemplate,
}: {
  block: WorkflowBlock;
  definition: WorkflowDefinition;
  readOnly: boolean;
  onChange: (next: WorkflowDefinition) => void;
  /** Open the template it was copied from; without it there is no button. */
  onOpenTemplate?: (id: string) => void;
}): JSX.Element {
  return (
    <section>
      <h4>{block.label}</h4>
      <p className="hint">
        Steps copied in together from the workflow template <code>{block.workflow}</code>. Changing them here
        does not change that template.
      </p>
      {onOpenTemplate && (
        <div className="actions">
          <button type="button" onClick={() => onOpenTemplate(block.workflow)}>
            Open template
          </button>
        </div>
      )}
      <label>
        Name
        <CommitField
          label="block name"
          value={block.label}
          disabled={readOnly}
          onCommit={(label) =>
            onChange(
              withBlock(definition, block.id, (one) => ({
                ...one,
                label: label.trim() || one.id,
              })),
            )
          }
        />
      </label>
      <label>
        Instructions for every step of this block
        <CommitField
          label="block instructions"
          multiline
          value={block.instructions}
          disabled={readOnly}
          onCommit={(instructions) =>
            onChange(withBlock(definition, block.id, (one) => ({ ...one, instructions })))
          }
        />
      </label>
    </section>
  );
}

/** A connection: where it goes, and the outcome that takes it. */
export function ConnectionInspector({
  edge,
  definition,
  choices,
  fromBlock,
  readOnly,
  labelOf,
  onName,
  onDelete,
}: {
  edge: WorkflowEdge;
  definition: WorkflowDefinition;
  /** The outcomes its step offers, when it lists them; otherwise the outcome is typed. */
  choices: readonly string[] | undefined;
  /** Whether it leaves a block rather than a step. */
  fromBlock: boolean;
  readOnly: boolean;
  labelOf: (id: string | undefined) => string;
  onName: (name: string) => void;
  onDelete: () => void;
}): JSX.Element {
  return (
    <section>
      <div className="workflow-inspector-title">
        <h4>
          {labelOf(edge.from)} → {labelOf(edge.to)}
        </h4>
        {!readOnly && (
          <button
            type="button"
            className="icon"
            aria-label="Delete connection"
            title="Delete this connection (or press Delete)"
            onClick={onDelete}
          >
            <TrashIcon title="Delete connection" />
          </button>
        )}
      </div>
      <label>
        Outcome
        {choices === undefined ? (
          <CommitField
            label="outcome"
            value={edge.outcome ?? ""}
            disabled={readOnly}
            placeholder="needed when the step has several ways out"
            onCommit={onName}
          />
        ) : (
          <OutcomeSelect
            value={edge.outcome}
            taken={edgesFrom(definition, edge.from)
              .filter((one) => one !== edge)
              .map((one) => one.outcome)}
            outcomes={choices}
            any={anyOutcome(fromBlock)}
            disabled={readOnly}
            onChange={onName}
          />
        )}
      </label>
    </section>
  );
}

/** Nothing selected: the workflow's own name, instructions, and where its agent asks and delegates. */
export function WorkflowSettings({
  definition,
  readOnly,
  onChange,
}: {
  definition: WorkflowDefinition;
  readOnly: boolean;
  onChange: (next: WorkflowDefinition) => void;
}): JSX.Element {
  return (
    <section>
      <h4>Workflow</h4>
      <label>
        Name
        <CommitField
          label="workflow name"
          value={definition.label}
          disabled={readOnly}
          onCommit={(label) => onChange({ ...definition, label })}
        />
      </label>
      <label>
        Instructions for every step
        <CommitField
          label="workflow instructions"
          multiline
          value={definition.instructions}
          disabled={readOnly}
          placeholder="Read once with the overview. For example: commit your changes between steps."
          onCommit={(instructions) => onChange({ ...definition, instructions })}
        />
      </label>
      <label>
        Questions
        <select
          aria-label="where the agent asks its questions"
          value={definition.questions ?? "harness"}
          disabled={readOnly}
          onChange={(event) => {
            const { questions: _questions, ...rest } = definition;
            onChange(event.target.value === "corvi" ? { ...rest, questions: "corvi" } : rest);
          }}
        >
          <option value="harness">In the agent's terminal</option>
          <option value="corvi">In Corvi, without stopping the agent</option>
        </select>
      </label>
      <p className="hint">
        {definition.questions === "corvi"
          ? "The agent posts its questions to the Questions page with a recommendation for each, and keeps working on its recommendations. Applies to agents started from now on."
          : "The agent asks in its terminal and waits there for your answer."}
      </p>
      <label>
        Subagents
        <select
          aria-label="where the agent delegates work"
          value={definition.subagents ?? ""}
          disabled={readOnly}
          onChange={(event) => {
            const { subagents: _subagents, ...rest } = definition;
            const chosen = SUBAGENT_CHOICES.find((choice) => choice.value === event.target.value);
            onChange(chosen === undefined ? rest : { ...rest, subagents: chosen.value });
          }}
        >
          <option value="">Corvi's or the harness's own</option>
          {SUBAGENT_CHOICES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <p className="hint">
        {SUBAGENT_CHOICES.find((choice) => choice.value === definition.subagents)?.hint ??
          "The agent has both and chooses for itself."}
      </p>
      <p className="hint">
        Select a step or a connection to edit it, and press Delete to remove it. Drag from a step's bottom
        handle to another step, or to End, to connect them, and from Start to the step the workflow begins
        with; right-click a step for more.
      </p>
    </section>
  );
}
