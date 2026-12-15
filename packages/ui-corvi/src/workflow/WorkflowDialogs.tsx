/** The dialogs a workflow's moves and saves need: finishing a step (which way, and a note for the
 * next one), saving a change's workflow as a template, and editing the step file a template's
 * step points to. */
import { type JSX, useEffect, useRef, useState } from "react";

import type { ChangeWorkflow } from "@corvi/contracts/change-workflow";
import type { ConfigEditorFile } from "../config-files/configFiles.ts";
import { waysOf } from "@corvi/change-workflow/validate";

const useModal = (): React.RefObject<HTMLDialogElement | null> => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return ref;
};

/** The ways to finish the step a workflow is at, as the done dialog and the step button offer them. `to`
 * is undefined for an outcome that is not connected: the step cannot be finished with it yet. */
export const waysToFinish = (
  workflow: ChangeWorkflow,
): readonly { readonly outcome: string | undefined; readonly to: string | undefined }[] => {
  const labelOf = (id: string): string => workflow.steps.find((step) => step.id === id)?.label ?? id;
  const step = workflow.steps.find((one) => one.id === workflow.current);
  return (step === undefined ? [] : waysOf(workflow, step)).map(({ outcome, edge }) => ({
    outcome,
    to: edge === undefined ? undefined : edge.to === undefined ? "End" : labelOf(edge.to),
  }));
};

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
  const ways = waysToFinish(workflow);
  const named = ways.filter((way) => way.outcome !== undefined);
  const [outcome, setOutcome] = useState<string | undefined>(
    initialOutcome ?? named.find((way) => way.to !== undefined)?.outcome,
  );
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
                  disabled={way.to === undefined}
                  onChange={() => setOutcome(way.outcome)}
                />
                <code>{way.outcome}</code> → {way.to ?? "not connected yet"}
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
          <button type="submit" className="primary" disabled={named.length > 0 && outcome === undefined}>
            Finish step
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A file already where a save can go: picking it reuses its id, and saving over it asks first. */
export type ExistingWorkflowFile = {
  readonly id: string;
  readonly label?: string;
  readonly scope: "global" | "workspace";
};

/** What the save dialog knows of the files already where it can save: still being read, read, or
 * not readable — which is not the same as there being none. */
export type ExistingWorkflowFiles =
  | { readonly status: "reading" }
  | { readonly status: "read"; readonly files: readonly ExistingWorkflowFile[] }
  | { readonly status: "failed"; readonly problem: string };

/** The files a save into Global or one workspace would replace, by the id a save names them with:
 * in Global, the path inside the type's own folder (`workflow-steps/plan` is saved as `plan`). */
const existingIn = (files: readonly ConfigEditorFile[]): readonly ExistingWorkflowFile[] =>
  files.flatMap((file): ExistingWorkflowFile[] =>
    file.place.source === "repository"
      ? []
      : [
          {
            id: file.place.source === "global" ? file.id.slice(file.id.indexOf("/") + 1) : file.id,
            scope: file.place.source,
            ...(file.label === undefined ? {} : { label: file.label }),
          },
        ],
  );

/** The file a save under `id` replaces, as the server resolves it: the one at that path, or else
 * the one file a bare name finds (`deploy` for `team/deploy`). */
export const replacedBy = (
  files: readonly ExistingWorkflowFile[],
  id: string,
): ExistingWorkflowFile | undefined => {
  const exact = files.find((file) => file.id === id);
  if (exact !== undefined || id.includes("/")) return exact;
  const byName = files.filter((file) => file.id.slice(file.id.lastIndexOf("/") + 1) === id);
  return byName.length === 1 ? byName[0] : undefined;
};

/** The files a save would replace, read afresh each time `load` is given (the dialog opening).
 * `null` while the dialog is closed. */
export const useExistingWorkflowFiles = (
  load: (() => Promise<readonly ConfigEditorFile[]>) | null,
): ExistingWorkflowFiles => {
  const [existing, setExisting] = useState<ExistingWorkflowFiles>({ status: "reading" });
  useEffect(() => {
    setExisting({ status: "reading" });
    if (load === null) return;
    let alive = true;
    load()
      .then((files) => alive && setExisting({ status: "read", files: existingIn(files) }))
      .catch(
        (error: unknown) =>
          alive &&
          setExisting({ status: "failed", problem: error instanceof Error ? error.message : String(error) }),
      );
    return () => {
      alive = false;
    };
  }, [load]);
  return existing;
};

/** Save into the catalogue: a change's workflow (the graph, not where it is) as a workflow
 * template, or one step of a graph as a workflow step. The files already in the chosen place are
 * listed to pick from; saving over one asks first. */
export function SaveAsDialog({
  what = "template",
  hint,
  initialId,
  workspace = true,
  existing,
  onCancel,
  onConfirm,
}: {
  what?: "template" | "step";
  /** What is saved, when it is not a change's whole workflow or one step. */
  hint?: string;
  initialId: string;
  /** Whether "this workspace" is a place it can go. */
  workspace?: boolean;
  /** The files already in the places it can go. */
  existing: ExistingWorkflowFiles;
  onCancel: () => void;
  /** `overwrite` is true once the user agreed to replace a file there (or saved without knowing). */
  onConfirm: (id: string, scope: "global" | "workspace", overwrite: boolean) => Promise<string | null>;
}): JSX.Element {
  const ref = useModal();
  const [id, setId] = useState(initialId);
  const [scope, setScope] = useState<"global" | "workspace">("global");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const here = existing.status === "read" ? existing.files.filter((file) => file.scope === scope) : [];
  const chosen = id.trim();
  const replaces = replacedBy(here, chosen);
  const place = scope === "global" ? "Global" : "this workspace";
  const noun = what === "template" ? "workflow template" : "workflow step";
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
        {hint ??
          (what === "template"
            ? "The steps and connections are saved; where this change is in them is not."
            : "Its name, who finishes it, its halt, its phase, its outcomes and its instructions are saved as a workflow step, which every workflow's toolbox then offers.")}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          // Nothing is saved before what it would replace is known; when that cannot be read, every
          // save asks.
          if (existing.status === "reading") return;
          const question =
            replaces !== undefined
              ? `Overwrite the ${noun} "${replaces.label ?? replaces.id}" (${replaces.id}) in ${place}? What it holds now is replaced${what === "step" ? ", and every workflow template that points to it changes with it" : ""}.`
              : existing.status === "failed"
                ? `Could not check whether ${place} already has a ${noun} "${chosen}". Save anyway? One that is there is replaced.`
                : null;
          if (question !== null && !window.confirm(question)) return;
          setBusy(true);
          // The id as typed: a bare name names the file it found (the one the question named), and
          // the save writes over that one, not beside it.
          void onConfirm(chosen, scope, question !== null).then((failure) => {
            setBusy(false);
            setProblem(failure);
          });
        }}
      >
        <label>
          Where
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value === "workspace" ? "workspace" : "global")}
          >
            <option value="global">everywhere (Global)</option>
            {workspace && <option value="workspace">this workspace</option>}
          </select>
        </label>
        <label>
          {what === "template" ? "Template id" : "Workflow step id"}
          <input autoFocus value={id} onChange={(e) => setId(e.target.value)} />
        </label>
        {replaces !== undefined && (
          <p className="hint warn">
            A {noun} with this id is already in {place}: saving replaces it.
          </p>
        )}
        <fieldset className="workflow-save-existing">
          <legend>Or replace one already in {place}</legend>
          {existing.status === "reading" ? (
            <p className="hint">reading…</p>
          ) : existing.status === "failed" ? (
            <p className="error">Could not read them: {existing.problem}</p>
          ) : here.length === 0 ? (
            <p className="hint">None yet.</p>
          ) : (
            <ul aria-label={`${noun}s in ${place}`}>
              {here.map((file) => (
                <li key={file.id}>
                  <button type="button" aria-pressed={file.id === chosen} onClick={() => setId(file.id)}>
                    {file.label ?? file.id} <code>{file.id}</code>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
        {problem && <p className="error">{problem}</p>}
        <div className="dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || chosen === "" || existing.status === "reading"}
          >
            {replaces !== undefined ? "Overwrite…" : existing.status === "failed" ? "Save…" : "Save"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A referenced step file, edited where the template is: the change reaches every template that
 * points to it. `onSave` answers the
 * reason it was refused, or null. */
export function StepFileDialog({
  file,
  onCancel,
  onSave,
}: {
  file: ConfigEditorFile;
  onCancel: () => void;
  onSave: (text: string) => Promise<string | null>;
}): JSX.Element {
  const ref = useModal();
  const [text, setText] = useState(file.text);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <dialog ref={ref} className="workflow-step-file-dialog" onCancel={onCancel} onClose={onCancel}>
      <h3>Workflow step {file.id}</h3>
      <p className="hint">
        <code>{file.path}</code>
        {" — every template that points to this step reads it."}
      </p>
      <textarea
        aria-label="workflow step file"
        rows={20}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {problem && <p className="error">{problem}</p>}
      <div className="dialog-actions">
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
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
      </div>
    </dialog>
  );
}
