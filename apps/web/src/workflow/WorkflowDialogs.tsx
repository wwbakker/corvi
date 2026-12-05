/** The dialogs a workflow's moves and saves need: finishing a step (which way, and a note for the
 * next one), saving a change's workflow as a template, and editing the step file a template's
 * step points to. */
import { type JSX, useEffect, useRef, useState } from "react";

import type { ChangeWorkflow, WorkflowFileDto } from "@corvi/contracts/change-workflow";
import { edgesFrom } from "@corvi/change-workflow/validate";

const useModal = (): React.RefObject<HTMLDialogElement | null> => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return ref;
};

/** The ways out of the step a workflow is at, as the done dialog offers them. */
export const outcomesOf = (
  workflow: ChangeWorkflow,
): readonly { outcome: string | undefined; to: string }[] =>
  edgesFrom(workflow, workflow.current).map((edge) => ({
    outcome: edge.outcome,
    to:
      edge.to === undefined ? "End" : (workflow.steps.find((step) => step.id === edge.to)?.label ?? edge.to),
  }));

/** Finish the current step as the user: pick the way out when there are several, and leave a note
 * the next step shows. */
export function DoneDialog({
  workflow,
  initialOutcome,
  onCancel,
  onConfirm,
}: {
  workflow: ChangeWorkflow;
  initialOutcome?: string;
  onCancel: () => void;
  onConfirm: (outcome: string | undefined, note: string) => void;
}): JSX.Element {
  const ref = useModal();
  const ways = outcomesOf(workflow);
  const named = ways.filter((way) => way.outcome !== undefined);
  const [outcome, setOutcome] = useState<string | undefined>(initialOutcome ?? named[0]?.outcome);
  const [note, setNote] = useState("");
  const step = workflow.steps.find((one) => one.id === workflow.current);
  return (
    <dialog ref={ref} onCancel={onCancel} onClose={onCancel}>
      <h3>Finish "{step?.label ?? workflow.current}"</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(named.length > 0 ? outcome : undefined, note);
        }}
      >
        {named.length > 0 && (
          <fieldset className="workflow-outcomes">
            <legend>Outcome</legend>
            {named.map((way) => (
              <label key={way.outcome} className="check">
                <input
                  type="radio"
                  name="outcome"
                  checked={outcome === way.outcome}
                  onChange={() => setOutcome(way.outcome)}
                />
                <code>{way.outcome}</code> → {way.to}
              </label>
            ))}
          </fieldset>
        )}
        {ways.length === 0 && (
          <p className="hint">This step has no way out: finishing it finishes the workflow.</p>
        )}
        <label>
          Note for the next step (optional)
          <textarea
            autoFocus
            rows={4}
            value={note}
            placeholder="What the next step should know: what to fix, what was decided."
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Finish step
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** Save into the catalogue: a change's workflow (the graph, not where it is) as a workflow
 * template, or one step of a graph as a workflow step. */
export function SaveAsDialog({
  what = "template",
  initialId,
  workspace = true,
  onCancel,
  onConfirm,
}: {
  what?: "template" | "step";
  initialId: string;
  /** Whether "this workspace" is a place it can go. */
  workspace?: boolean;
  onCancel: () => void;
  onConfirm: (id: string, scope: "global" | "workspace") => Promise<string | null>;
}): JSX.Element {
  const ref = useModal();
  const [id, setId] = useState(initialId);
  const [scope, setScope] = useState<"global" | "workspace">("global");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <dialog
      ref={ref}
      // Escape while the save is on its way would leave its answer nowhere to land.
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
      onClose={onCancel}
    >
      <h3>{what === "template" ? "Save as a workflow template" : "Save to the workflow steps catalogue"}</h3>
      <p className="hint">
        {what === "template"
          ? "The steps and connections are saved; where this change is in them is not."
          : "Its name, who finishes it, its halt, its phase and its instructions are saved as a workflow step, which every workflow's toolbox then offers."}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          void onConfirm(id.trim(), scope).then((failure) => {
            setBusy(false);
            setProblem(failure);
          });
        }}
      >
        <label>
          {what === "template" ? "Template id" : "Workflow step id"}
          <input autoFocus value={id} onChange={(e) => setId(e.target.value)} />
        </label>
        <label>
          Where
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value === "workspace" ? "workspace" : "global")}
          >
            <option value="global">everywhere (global)</option>
            {workspace && <option value="workspace">this workspace</option>}
          </select>
        </label>
        {problem && <p className="error">{problem}</p>}
        <div className="dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || id.trim() === ""}>
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A referenced step file, edited where the template is: the change reaches every template that
 * points to it. A shipped or checkout file is shown but not written here. `onSave` answers the
 * reason it was refused, or null. */
export function StepFileDialog({
  file,
  onCancel,
  onSave,
}: {
  file: WorkflowFileDto;
  onCancel: () => void;
  onSave: (text: string) => Promise<string | null>;
}): JSX.Element {
  const ref = useModal();
  const [text, setText] = useState(file.text);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const writable = file.scope === "global" || file.scope === "workspace";
  return (
    <dialog ref={ref} className="workflow-step-file-dialog" onCancel={onCancel} onClose={onCancel}>
      <h3>Workflow step {file.id}</h3>
      <p className="hint">
        <code>{file.path}</code>
        {writable
          ? " — every template that points to this step reads it."
          : " — this file is not edited here: open it from the Workflow steps page."}
      </p>
      <textarea
        aria-label="workflow step file"
        rows={20}
        value={text}
        readOnly={!writable}
        onChange={(e) => setText(e.target.value)}
      />
      {problem && <p className="error">{problem}</p>}
      <div className="dialog-actions">
        <button type="button" onClick={onCancel} disabled={busy}>
          {writable ? "Cancel" : "Close"}
        </button>
        {writable && (
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onSave(text).then((failure) => {
                setBusy(false);
                setProblem(failure);
              });
            }}
          >
            Save step file
          </button>
        )}
      </div>
    </dialog>
  );
}
