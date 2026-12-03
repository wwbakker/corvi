/**
 * A change's Workflow tab: the steps an agent follows for this change, where it is in them, and
 * what happened so far — editable while it runs. The graph is the change's own copy
 * (`<change>/workflow.yaml`), so editing it here never touches the template it came from; "Save
 * as template" goes the other way.
 *
 * Moves (finish, continue, jump, halt) are operations the server applies to the file as it is
 * now, by the user. Edits to the graph are whole-file writes against the revision last read: an
 * agent that moved the pointer meanwhile makes the write fail, the page re-reads, and the edit is
 * made again on what is there.
 */
import { type JSX, useMemo, useRef, useState } from "react";

import type {
  ChangeWorkflow,
  WorkflowDefinition,
  WorkflowHistoryEntry,
} from "@corvi/contracts/change-workflow";
import { visitsOf } from "@corvi/change-workflow/transitions";
import { validateDefinition } from "@corvi/change-workflow/validate";
import { ChangeId } from "@corvi/contracts/changes";
import { useChangeClient } from "../app-root/sources/sources.ts";
import { WorkflowCanvas } from "./WorkflowCanvas.tsx";
import { DoneDialog, SaveAsDialog } from "./WorkflowDialogs.tsx";
import { useChangeWorkflow, useWorkflowLibrary } from "./useChangeWorkflow.ts";

const STATUS_TEXT = { running: "running", waiting: "halted: waiting for you", finished: "finished" } as const;

/** A change's workflow with an edited graph: the pointer follows a step that was renamed. */
const withDefinition = (workflow: ChangeWorkflow, next: WorkflowDefinition): ChangeWorkflow => {
  const ids = new Set(next.steps.map((step) => step.id));
  let current = workflow.current;
  if (!ids.has(current)) {
    const fresh = next.steps.filter((step) => !workflow.steps.some((old) => old.id === step.id));
    if (fresh.length === 1 && fresh[0] !== undefined) current = fresh[0].id;
  }
  return { ...workflow, ...next, current };
};

const when = (at: string): string => {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? at
    : date.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
};

function HistoryEntry({
  entry,
  labelOf,
}: {
  entry: WorkflowHistoryEntry;
  labelOf: (id: string) => string;
}): JSX.Element {
  const what =
    entry.event === "start"
      ? `started at ${labelOf(entry.step)}`
      : entry.event === "done"
        ? `finished ${labelOf(entry.step)}${entry.outcome ? ` (${entry.outcome})` : ""}${entry.to ? ` → ${labelOf(entry.to)}` : " — the end"}`
        : entry.event === "proceed"
          ? `continued into ${labelOf(entry.step)}`
          : `jumped to ${labelOf(entry.step)}`;
  return (
    <li className={`workflow-event ${entry.event}`}>
      <span className="who">{entry.by}</span> {what}
      <span className="at">{when(entry.at)}</span>
      {entry.note && <blockquote>{entry.note}</blockquote>}
    </li>
  );
}

export function WorkflowPage({
  changeId,
  readOnly = false,
}: {
  changeId: string;
  readOnly?: boolean;
}): JSX.Element {
  const state = useChangeWorkflow(changeId);
  const library = useWorkflowLibrary(changeId);
  const client = useChangeClient();
  const [optimistic, setOptimistic] = useState<ChangeWorkflow | null>(null);
  const [localProblem, setLocalProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [savingAs, setSavingAs] = useState(false);
  const [template, setTemplate] = useState<string>("");
  const [savedAs, setSavedAs] = useState<string | null>(null);
  // The edits still on their way: the optimistic graph stands until the last of them lands.
  const inFlight = useRef(0);

  const workflow = optimistic ?? state.workflow;
  // How often each step was finished, as `workflow show` counts it.
  const visits = useMemo(
    () => new Map((workflow?.steps ?? []).map((step) => [step.id, visitsOf(workflow!, step.id)])),
    [workflow],
  );

  if (state.response === undefined) return <p className="hint">loading…</p>;

  if (state.response.problems !== undefined) {
    return (
      <section className="workflow-page">
        <div className="error-banner">
          This change's workflow.yaml does not read:
          <ul>
            {state.response.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
          Fix the file, or detach it to start over.
        </div>
        {!readOnly && (
          <button type="button" onClick={() => void state.detach()}>
            Detach the workflow
          </button>
        )}
      </section>
    );
  }

  if (workflow === null) {
    const templates = library?.templates ?? [];
    const chosen = template || templates[0]?.key || "";
    return (
      <section className="workflow-page workflow-empty">
        <h3>No workflow</h3>
        <p className="hint">
          A workflow is the steps an agent follows for this change — plan, implement, review — with halts
          where you want to look before it goes on. Attach one from a template; you can change it here
          afterwards.
        </p>
        {!readOnly && (
          <div className="workflow-attach">
            <select
              aria-label="workflow template"
              value={chosen}
              onChange={(e) => setTemplate(e.target.value)}
            >
              {templates.map((one) => (
                <option key={one.key} value={one.key}>
                  {one.label} ({one.key})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="primary"
              disabled={chosen === "" || state.busy}
              onClick={() => void state.attach(chosen)}
            >
              Attach
            </button>
          </div>
        )}
        {state.problem && <div className="error-banner">{state.problem}</div>}
      </section>
    );
  }

  const finished = workflow.status === "finished";
  const step = workflow.steps.find((one) => one.id === workflow.current);
  const labelOf = (id: string): string => workflow.steps.find((one) => one.id === id)?.label ?? id;

  const save = (next: WorkflowDefinition): boolean => {
    const errors = validateDefinition(next).errors;
    if (errors.length > 0) {
      setLocalProblem(errors.join("; "));
      return false;
    }
    setLocalProblem(null);
    const merged = withDefinition(workflow, next);
    setOptimistic(merged);
    inFlight.current += 1;
    void state.replace(merged).finally(() => {
      inFlight.current -= 1;
      if (inFlight.current === 0) setOptimistic(null);
    });
    return true;
  };

  return (
    <section className="workflow-page">
      <div className="workflow-header">
        <h3>{workflow.label}</h3>
        {workflow.template && <span className="hint">from template {workflow.template}</span>}
        <span className={`workflow-status ${workflow.active ? workflow.status : "off"}`}>
          {finished
            ? "finished"
            : workflow.active
              ? `${step?.label ?? workflow.current} · ${STATUS_TEXT[workflow.status]}`
              : `off · at ${step?.label ?? workflow.current}`}
        </span>
        <span className="spacer" />
        {!readOnly && !finished && (
          <button
            type="button"
            className={workflow.active ? undefined : "primary"}
            disabled={state.busy}
            title={
              workflow.active
                ? "work on this change by hand: the workflow keeps its place until you turn it on"
                : "follow the workflow again, from where it was"
            }
            onClick={() => void state.operate({ op: "active", on: !workflow.active })}
          >
            {workflow.active ? "Turn off" : "Turn on"}
          </button>
        )}
        {!readOnly && workflow.active && workflow.status === "waiting" && (
          <button
            type="button"
            className="primary"
            disabled={state.busy}
            onClick={() => void state.operate({ op: "proceed" })}
          >
            Continue
          </button>
        )}
        {!readOnly && workflow.active && workflow.status === "running" && (
          <button type="button" disabled={state.busy} onClick={() => setDone(true)}>
            Finish step…
          </button>
        )}
        <button type="button" onClick={() => setSavingAs(true)}>
          Save as template…
        </button>
        {!readOnly && (
          <button
            type="button"
            title="remove this change's workflow; the history goes with it"
            onClick={() => {
              if (window.confirm(`Detach "${workflow.label}" from ${changeId}? Its history goes with it.`))
                void state.detach();
            }}
          >
            Detach
          </button>
        )}
      </div>
      {!workflow.active && !finished && (
        <div className="notice">
          This workflow is off: you are working on {changeId} without it, and agents are told not to follow
          it. It keeps its place and history; edit it freely, and turn it on to pick it up again.
        </div>
      )}
      {(localProblem ?? state.problem) && <div className="error-banner">{localProblem ?? state.problem}</div>}
      {state.response.warnings?.map((warning) => (
        <div key={warning} className="notice warn">
          {warning}
        </div>
      ))}
      {savedAs && <div className="notice">saved as {savedAs}</div>}
      <WorkflowCanvas
        definition={workflow}
        library={library?.steps ?? []}
        readOnly={readOnly}
        current={workflow.current}
        status={workflow.status}
        visits={visits}
        onChange={save}
        onHalt={(id, on) => void state.operate({ op: "halt", step: id, on })}
        onJump={readOnly ? undefined : (id) => void state.operate({ op: "jump", step: id })}
        aside={
          <section className="workflow-history">
            <h4>History</h4>
            <ol>
              {[...workflow.history].reverse().map((entry, index) => (
                <HistoryEntry key={`${entry.at}-${index}`} entry={entry} labelOf={labelOf} />
              ))}
            </ol>
          </section>
        }
      />
      {done && (
        <DoneDialog
          workflow={workflow}
          onCancel={() => setDone(false)}
          onConfirm={(outcome, note) => {
            setDone(false);
            void state.operate({
              op: "done",
              ...(outcome === undefined ? {} : { outcome }),
              ...(note.trim() === "" ? {} : { note: note.trim() }),
            });
          }}
        />
      )}
      {savingAs && (
        <SaveAsDialog
          initialId={workflow.template ?? "my-workflow"}
          onCancel={() => setSavingAs(false)}
          onConfirm={async (id, scope) => {
            try {
              const saved = await client.workflow.saveAs(ChangeId.make(changeId), { id, scope });
              setSavingAs(false);
              setSavedAs(saved.key);
              return null;
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          }}
        />
      )}
    </section>
  );
}
