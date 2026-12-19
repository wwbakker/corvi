/**
 * A change's Workflow tab: the steps an agent follows for this change, where it is in them, and
 * what happened so far — editable while it runs. The graph is the change's own copy
 * (`<change>/workflow.yaml`), so editing it here never touches the template it came from; "Save
 * as template" goes the other way.
 *
 * Moves (continue, jump, halt — finishing a step is the step button's) are operations the server applies to the file as it is
 * now, by the user. Edits to the graph are whole-file writes against the revision last read: an
 * agent that moved the pointer meanwhile makes the write fail, the page re-reads, and the edit is
 * made again on what is there.
 */
import { type JSX, useMemo, useRef, useState } from "react";

import type {
  ChangeWorkflow,
  WorkflowDefinition,
  WorkflowHistoryEntry,
  WorkflowLibraryDto,
} from "@corvi/contracts/change-workflow";
import { qualifiedLabelOf } from "@corvi/change-workflow/blocks";
import { visitsOf } from "@corvi/change-workflow/transitions";
import { validateDefinition } from "@corvi/change-workflow/validate";
import { ChangeId } from "@corvi/contracts/changes";
import { useChangeClient } from "../app-root/sources/sources.ts";
import { WorkflowCanvas } from "./WorkflowCanvas.tsx";
import { OpenIcon, SaveIcon, ToggleOffIcon, ToggleOnIcon, TrashIcon } from "../app-root/ui/icons.tsx";
import { SaveAsDialog, useExistingWorkflowFiles } from "./WorkflowDialogs.tsx";
import { readConfigFiles, type ConfigPlace } from "../config-files/configFiles.ts";
import { useChangeWorkflow, useWorkflowLibrary } from "./useChangeWorkflow.ts";
import { templatePlaceOf, type TemplatePlace } from "./templatePlace.ts";
import { withDefinition } from "./withDefinition.ts";

const STATUS_TEXT = { running: "running", waiting: "halted: waiting for you", finished: "finished" } as const;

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
  onOpenTemplate,
}: {
  changeId: string;
  readOnly?: boolean;
  /** Go to a workflow template's own file, where it is edited; `workspace` is the change's. Answers why
   * not when it cannot be opened from here. */
  onOpenTemplate: (template: TemplatePlace, workspace: string) => string | undefined;
}): JSX.Element {
  const state = useChangeWorkflow(changeId);
  const [library, setLibrary] = useWorkflowLibrary(changeId);
  const client = useChangeClient();
  const [optimistic, setOptimistic] = useState<ChangeWorkflow | null>(null);
  const [localProblem, setLocalProblem] = useState<string | null>(null);
  /** The save dialog: the whole workflow as a template, or one step to the steps catalogue. */
  const [savingAs, setSavingAs] = useState<{ step?: string } | null>(null);
  const [template, setTemplate] = useState<string>("");
  const [savedAs, setSavedAs] = useState<string | null>(null);
  // The files a save would replace, read from the change's own server each time the dialog opens.
  const savingWhat = savingAs === null ? null : savingAs.step === undefined ? "workflow" : "step";
  const loadExisting = useMemo(() => {
    if (savingWhat === null) return null;
    const workspace = library?.workspace;
    const places: ConfigPlace[] = [
      ...(workspace === undefined
        ? []
        : [
            {
              id: workspace,
              label: workspace,
              source: "workspace" as const,
              workspace,
              client,
              root: { _tag: "workspace" as const, workspace },
            },
          ]),
    ];
    return () => readConfigFiles(places, [savingWhat]);
  }, [savingWhat, library?.workspace, client]);
  const existing = useExistingWorkflowFiles(loadExisting);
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
              className="icon"
              aria-label="Open"
              title="open this workflow template for the change: a copy, yours to change"
              disabled={chosen === "" || state.busy}
              onClick={() => void state.attach(chosen)}
            >
              <OpenIcon title="Open" />
            </button>
          </div>
        )}
        {state.problem && <div className="error-banner">{state.problem}</div>}
      </section>
    );
  }

  const finished = workflow.status === "finished";
  const labelOf = (id: string): string => qualifiedLabelOf(workflow, id);
  const current = labelOf(workflow.current);

  const problem = localProblem ?? state.problem;
  /** Open the template a block was copied from, or say why it cannot be. */
  const openTemplate = ({ templates, nameable, workspace }: WorkflowLibraryDto, reference: string): void => {
    const place = templatePlaceOf(nameable ?? templates.map(({ key }) => key), reference);
    setLocalProblem(("problem" in place ? place.problem : onOpenTemplate(place, workspace)) ?? null);
  };

  const save = (next: WorkflowDefinition): boolean => {
    const merged = withDefinition(workflow, next);
    const errors = validateDefinition(merged).errors;
    if (errors.length > 0) {
      setLocalProblem(errors.join("; "));
      return false;
    }
    setLocalProblem(null);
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
              ? `${current} · ${STATUS_TEXT[workflow.status]}`
              : `disabled · at ${current}`}
        </span>
        <span className="spacer" />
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
        {!readOnly && !finished && (
          <button
            type="button"
            className="icon"
            aria-label={workflow.active ? "Disable" : "Enable"}
            aria-pressed={workflow.active}
            disabled={state.busy}
            title={
              workflow.active
                ? "Disable: work on this change by hand; the workflow keeps its place until you enable it"
                : "Enable: follow the workflow again, from where it was"
            }
            onClick={() => void state.operate({ op: "active", on: !workflow.active })}
          >
            {workflow.active ? <ToggleOnIcon title="Disable" /> : <ToggleOffIcon title="Enable" />}
          </button>
        )}
        <button
          type="button"
          className="icon"
          aria-label="Save as template"
          title="Save as template…"
          onClick={() => setSavingAs({})}
        >
          <SaveIcon title="Save as template" />
        </button>
        {!readOnly && (
          <button
            type="button"
            className="icon"
            aria-label="Detach"
            title="Detach: remove this change's workflow; the history goes with it"
            onClick={() => {
              if (window.confirm(`Detach "${workflow.label}" from ${changeId}? Its history goes with it.`))
                void state.detach();
            }}
          >
            <TrashIcon title="Detach" />
          </button>
        )}
      </div>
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
        onSaveStep={(id) => setSavingAs({ step: id })}
        {...(library === undefined
          ? {}
          : { onOpenTemplate: (reference: string) => openTemplate(library, reference) })}
        messages={
          <>
            {problem && <div className="error-banner">{problem}</div>}
            {!workflow.active && !finished && (
              <div className="notice">
                Disabled: agents are told not to follow it. It keeps its place until you enable it.
              </div>
            )}
            {state.response.warnings?.map((warning) => (
              <div key={warning} className="notice warn">
                {warning}
              </div>
            ))}
            {savedAs && <div className="notice">saved as {savedAs}</div>}
          </>
        }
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
      {savingAs !== null && (
        <SaveAsDialog
          what={savingAs.step === undefined ? "template" : "step"}
          initialId={savingAs.step ?? workflow.template ?? "my-workflow"}
          existing={existing}
          place="this workspace"
          onCancel={() => setSavingAs(null)}
          onConfirm={async (id, overwrite) => {
            try {
              // The dialog asked before replacing a file there: only then may the save replace one.
              const saved = await client.workflow.saveAs(ChangeId.make(changeId), {
                id,
                scope: "workspace",
                ...(savingAs.step === undefined ? {} : { step: savingAs.step }),
                ...(overwrite ? { overwrite: true } : {}),
              });
              setSavingAs(null);
              setSavedAs(saved.key);
              setLibrary(saved.library);
              // A saved step now remembers its step file: read the workflow the server wrote.
              if (savingAs.step !== undefined) state.reload();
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
