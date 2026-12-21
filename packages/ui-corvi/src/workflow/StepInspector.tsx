/** The inspector for a selected step, and the read-only pieces other inspectors share with it. */
import { type JSX, useState } from "react";

import type { WorkflowDefinition, WorkflowStep } from "@corvi/contracts/change-workflow";
import { endingsOf, qualifiedLabelOf } from "@corvi/change-workflow/blocks";
import { STEP_ID, type WorkflowStepPhase } from "@corvi/change-workflow/model";
import { edgesFrom, outcomesOf } from "@corvi/change-workflow/validate";
import { TrashIcon } from "../app-root/ui/icons.tsx";
import { CommitField } from "./CommitField.tsx";
import { StepOutcomes, anyOutcome } from "./WorkflowOutcomes.tsx";
import {
  addOutcome,
  edgeKey,
  removeOutcome,
  renameStepId,
  renameStepOutcome,
  unconnectedOutcomes,
  withStep,
} from "./graph.ts";

/** A template step's reference this page cannot fill in, and why; `missing` when the file is
 * not there at all (a problem), not merely unread. */
export type UnresolvedReference = { readonly message: string; readonly missing: boolean };

export function StepInspector({
  step,
  definition,
  readOnly,
  reference,
  copy,
  inner,
  unresolved,
  canSave,
  onOpenStepFile,
  onOpenTemplate,
  onWriteOut,
  labelOf,
  onHalt,
  onChange,
  onEnd,
  onDelete,
  onDeleteEdge,
  unremovable,
}: {
  step: WorkflowStep;
  definition: WorkflowDefinition;
  readOnly: boolean;
  /** The workflow step file this template step points to: its fields are read-only here. */
  reference: string | undefined;
  /** A template step written out in full: the template's own copy. */
  copy: boolean;
  /** The workflow a block stands for, when it is known here. */
  inner: WorkflowDefinition | undefined;
  /** Why a reference has no content here, when it has none. */
  unresolved: UnresolvedReference | undefined;
  /** Whether "Save to catalogue…" is offered here. */
  canSave: boolean;
  onOpenStepFile: ((id: string) => void) | undefined;
  /** Open the template a block points to; without it there is no button. */
  onOpenTemplate?: (id: string) => void;
  /** Write a block out in place; without it there is no button. */
  onWriteOut?: () => void;
  labelOf: (id: string | undefined) => string;
  onHalt: () => void;
  onChange: (next: WorkflowDefinition) => void;
  onEnd: () => void;
  onDelete: () => void;
  /** Delete one of its ways out, after asking. */
  onDeleteEdge: (key: string) => void;
  /** Why the step cannot be deleted, when it cannot. */
  unremovable?: string;
}): JSX.Element {
  const [idProblem, setIdProblem] = useState<string | null>(null);
  const edit = (change: (step: WorkflowStep) => WorkflowStep): void =>
    onChange(withStep(definition, step.id, change));
  const ways = edgesFrom(definition, step.id);
  const unconnected = unconnectedOutcomes(definition, step, inner);
  const outcomes = outcomesOf(definition, step);
  const deleteOutcome = (outcome: string): void => {
    const way = ways.find((edge) => edge.outcome === outcome);
    if (
      way !== undefined &&
      !window.confirm(`Delete the outcome "${outcome}" and its connection to ${labelOf(way.to)}?`)
    )
      return;
    onChange(removeOutcome(definition, step.id, outcome));
  };
  // A referenced step's fields are its step file's; only its id and its ways out are the template's.
  const fixed = readOnly || reference !== undefined;
  return (
    <section>
      <div className="workflow-inspector-title">
        <h4>{step.label}</h4>
        {!readOnly && (
          <button
            type="button"
            className="icon"
            aria-label="Delete step"
            disabled={unremovable !== undefined}
            title={unremovable ?? "Delete this step (or press Delete)"}
            onClick={onDelete}
          >
            <TrashIcon title="Delete step" />
          </button>
        )}
      </div>
      {reference !== undefined && (
        <div className="workflow-reference">
          {unresolved !== undefined ? (
            <p className={unresolved.missing ? "error" : "hint"}>{unresolved.message}</p>
          ) : (
            <p className="hint">
              From the workflow step <code>{reference}</code>: what it does is that file's, and editing the
              file changes every template that points to it.
            </p>
          )}
          {unresolved === undefined && (
            <div className="actions">
              {onOpenStepFile && (
                <button type="button" onClick={() => onOpenStepFile(reference)}>
                  Edit step file
                </button>
              )}
              {!readOnly && (
                <button
                  type="button"
                  title="keep a copy of the step in this template, to edit here without touching the file"
                  onClick={() => edit(({ step: _reference, ...one }) => one)}
                >
                  Make a copy
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {step.workflow !== undefined && (
        <div className="workflow-reference">
          {unresolved !== undefined ? (
            <p className={unresolved.missing ? "error" : "hint"}>{unresolved.message}</p>
          ) : (
            <p className="hint">
              The whole workflow template <code>{step.workflow}</code>, as one block: editing that template
              changes every template that contains it.
            </p>
          )}
          {unresolved === undefined && (onOpenTemplate !== undefined || onWriteOut !== undefined) && (
            <div className="actions">
              {onOpenTemplate && (
                <button type="button" onClick={() => onOpenTemplate(step.workflow ?? "")}>
                  Open template
                </button>
              )}
              {onWriteOut && (
                <button
                  type="button"
                  title="keep a copy of the template's steps in this template, to edit here without touching the template"
                  onClick={onWriteOut}
                >
                  Write out here
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {copy && (
        <p className="hint workflow-copy">
          A copy kept in this template.
          {canSave &&
            " Save to catalogue… (right-click the step) makes it a workflow step this template points to."}
        </p>
      )}
      {step.workflow === undefined && (
        <label>
          Name
          <CommitField
            label="step name"
            value={step.label}
            disabled={fixed}
            onCommit={(label) => edit((one) => ({ ...one, label }))}
          />
        </label>
      )}
      <label>
        Id
        <CommitField
          label="step id"
          value={step.id}
          disabled={readOnly}
          onCommit={(id) => {
            const next = id.trim();
            if (!STEP_ID.test(next)) return setIdProblem("letters, digits, dots, dashes and underscores");
            if (next === step.id) return setIdProblem(null);
            if (definition.steps.some((one) => one.id === next)) return setIdProblem(`"${next}" is taken`);
            setIdProblem(null);
            onChange(renameStepId(definition, step.id, next));
          }}
        />
      </label>
      {idProblem && <p className="error">{idProblem}</p>}
      {step.workflow !== undefined ? (
        inner !== undefined && <WorkflowContents definition={inner} />
      ) : (
        <>
          <label>
            Who finishes it
            <select
              value={step.kind}
              disabled={fixed}
              onChange={(e) =>
                edit((one) => ({ ...one, kind: e.target.value === "user" ? "user" : "agent" }))
              }
            >
              <option value="agent">the agent or the user</option>
              <option value="user">only the user</option>
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={step.halt} disabled={fixed} onChange={onHalt} />
            Halt before this step: wait for the user to say continue
          </label>
          <PhaseSelect
            value={step.phase}
            disabled={fixed}
            onChange={(phase) =>
              edit(({ phase: _old, ...one }) => (phase === undefined ? one : { ...one, phase }))
            }
          />
          {(!fixed || outcomes.length > 0) && (
            <StepOutcomes
              outcomes={outcomes}
              disabled={fixed}
              hint={
                reference === undefined
                  ? "The results this step can finish with. Each arrow out of it takes one; the instructions say when to pick which."
                  : step.outcomes === undefined
                    ? "Named on this template's arrows: the step file lists none."
                    : "Listed in the step file. Each arrow out of this step takes one."
              }
              onAdd={(outcome) => onChange(addOutcome(definition, step.id, outcome))}
              onRename={(from, to) => onChange(renameStepOutcome(definition, step.id, from, to))}
              onRemove={deleteOutcome}
            />
          )}
          <label>
            Instructions
            <CommitField
              label="step instructions"
              multiline
              value={step.instructions}
              disabled={fixed}
              placeholder="What to do in this step, and when it is done. Placeholders like {plan} and {id} are filled in."
              onCommit={(instructions) => edit((one) => ({ ...one, instructions }))}
            />
          </label>
        </>
      )}
      <h5>Ways out</h5>
      {ways.length === 0 && unconnected.length === 0 && (
        <p className="hint">
          None: finishing this {step.workflow === undefined ? "step" : "block"} finishes the workflow.
        </p>
      )}
      <ul className="workflow-ways">
        {ways.map((edge) => (
          <li key={edgeKey(edge)}>
            <span>
              {edge.outcome ? (
                <code>{edge.outcome}</code>
              ) : step.workflow === undefined && outcomes.length === 0 ? (
                "done"
              ) : (
                anyOutcome(step.workflow !== undefined)
              )}{" "}
              → {labelOf(edge.to)}
            </span>
            {!readOnly && (
              <button
                type="button"
                title="delete this connection"
                onClick={() => onDeleteEdge(edgeKey(edge))}
              >
                ✕
              </button>
            )}
          </li>
        ))}
        {unconnected.map((outcome) => (
          <li key={`unconnected ${outcome}`} className="unconnected">
            <span>
              <code>{outcome}</code> → not connected yet
            </span>
          </li>
        ))}
      </ul>
      {!readOnly && (unconnected.length > 0 || !ways.some((edge) => edge.to === undefined)) && (
        <button type="button" onClick={onEnd}>
          Add a way out that ends the workflow
        </button>
      )}
    </section>
  );
}

/** What a block brings in: its workflow's steps in order, and the ways it ends. */
export function WorkflowContents({ definition }: { definition: WorkflowDefinition }): JSX.Element {
  const outcomes = [...new Set(endingsOf(definition).map((ending) => ending.outcome))];
  return (
    <div className="workflow-contents">
      <h5>Steps</h5>
      <ol>
        {definition.steps.map((step) => (
          <li key={step.id}>{qualifiedLabelOf(definition, step.id)}</li>
        ))}
      </ol>
      <h5>Ends with</h5>
      <ul>
        {outcomes.map((outcome) => (
          <li key={outcome ?? ""}>{outcome === undefined ? "no named outcome" : <code>{outcome}</code>}</li>
        ))}
      </ul>
    </div>
  );
}

const PHASES: readonly WorkflowStepPhase[] = ["Ideation", "Implementation", "Verification", "Blocked"];

/** The change's phase on arriving at a step: none, or one of the working phases. */
export function PhaseSelect({
  value,
  disabled,
  onChange,
}: {
  value: WorkflowStepPhase | undefined;
  disabled: boolean;
  onChange?: (phase: WorkflowStepPhase | undefined) => void;
}): JSX.Element {
  return (
    <label>
      Change phase on arrival
      <select
        aria-label="change phase on arrival"
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) => onChange?.(PHASES.find((phase) => phase === e.target.value))}
      >
        <option value="">leave the phase as it is</option>
        {PHASES.map((phase) => (
          <option key={phase} value={phase}>
            {phase}
          </option>
        ))}
      </select>
    </label>
  );
}
