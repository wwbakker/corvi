/** The change's current workflow step, in the title row left of its phase: where the agent is,
 * and the moves the user makes most — finish the step (by one of its ways out), continue past a
 * halt, halt before what comes next, jump to another step, turn the workflow off — without opening
 * the Workflow tab. While the workflow is disabled the button stays, muted, to enable it again. */
import { type JSX, useState } from "react";

import type { ChangeWorkflow } from "@corvi/contracts/change-workflow";
import { edgesFrom } from "@corvi/change-workflow/validate";
import { ActionsMenu, type Action } from "../app-root/ui/ActionsMenu.tsx";
import { DoneDialog, outcomesOf } from "./WorkflowDialogs.tsx";
import { useChangeWorkflow } from "./useChangeWorkflow.ts";

/** The one step the current step leads to, when there is exactly one: what "halt before the next
 * step" is about. */
const nextStepOf = (workflow: ChangeWorkflow): string | undefined => {
  const targets = new Set(edgesFrom(workflow, workflow.current).map((edge) => edge.to));
  const [only] = [...targets];
  return targets.size === 1 ? only : undefined;
};

export function WorkflowStepButton({
  changeId,
  blocked = false,
  onOpen,
}: {
  changeId: string;
  blocked?: boolean;
  /** Open the change's Workflow tab. */
  onOpen: () => void;
}): JSX.Element | null {
  const state = useChangeWorkflow(changeId);
  const [finishing, setFinishing] = useState<{ outcome?: string } | null>(null);
  const workflow = state.workflow;
  if (workflow === null) return null;

  const step = workflow.steps.find((one) => one.id === workflow.current);
  const label = workflow.status === "finished" ? "Workflow finished" : (step?.label ?? workflow.current);
  const held = blocked || state.busy;

  if (!workflow.active) {
    return (
      <>
        <ActionsMenu
          className="workflow-step off"
          label="○ Workflow disabled"
          actions={[
            {
              label: `Enable (at ${label})`,
              title: "follow the workflow again, from where it was",
              disabled: held,
              onSelect: () => void state.operate({ op: "active", on: true }),
            },
            { label: "Open the workflow", separated: true, onSelect: onOpen },
          ]}
        />
        {state.problem && (
          <span className="workflow-step-problem error" role="alert" title={state.problem}>
            {state.problem}
          </span>
        )}
      </>
    );
  }

  const next = nextStepOf(workflow);
  const nextStep = next === undefined ? undefined : workflow.steps.find((one) => one.id === next);
  const ways = outcomesOf(workflow).filter((way) => way.outcome !== undefined);

  const actions: Action[] = [];
  if (workflow.status === "waiting") {
    actions.push({
      label: `Continue into ${label}`,
      disabled: held,
      onSelect: () => void state.operate({ op: "proceed" }),
    });
  }
  // A halted step is not started yet: it is continued, not finished.
  if (workflow.status === "running") {
    if (ways.length === 0) {
      actions.push({ label: "Finish this step", disabled: held, onSelect: () => setFinishing({}) });
    } else {
      for (const way of ways) {
        actions.push({
          label: `Finish: ${way.outcome} → ${way.to}`,
          disabled: held,
          onSelect: () => setFinishing({ ...(way.outcome === undefined ? {} : { outcome: way.outcome }) }),
        });
      }
    }
    if (nextStep !== undefined) {
      actions.push({
        label: nextStep.halt ? `Don't halt before ${nextStep.label}` : `Halt before ${nextStep.label}`,
        disabled: held,
        onSelect: () => void state.operate({ op: "halt", step: nextStep.id, on: !nextStep.halt }),
      });
    }
  }
  if (workflow.status !== "finished") {
    workflow.steps
      .filter((one) => one.id !== workflow.current)
      .forEach((one, index) =>
        actions.push({
          label: `Jump to ${one.label}`,
          title: "move the workflow to this step, ignoring halts",
          separated: index === 0,
          disabled: held,
          onSelect: () => void state.operate({ op: "jump", step: one.id }),
        }),
      );
  }
  if (workflow.status !== "finished") {
    actions.push({
      label: "Disable the workflow",
      title: "work on this change by hand: the workflow keeps its place until you turn it on",
      separated: true,
      disabled: held,
      onSelect: () => void state.operate({ op: "active", on: false }),
    });
  }
  actions.push({ label: "Open the workflow", separated: workflow.status === "finished", onSelect: onOpen });

  return (
    <>
      <ActionsMenu className={`workflow-step ${workflow.status}`} label={label} actions={actions} />
      {state.problem && (
        <span className="workflow-step-problem error" role="alert" title={state.problem}>
          {state.problem}
        </span>
      )}
      {finishing !== null && (
        <DoneDialog
          workflow={workflow}
          {...(finishing.outcome === undefined ? {} : { initialOutcome: finishing.outcome })}
          onCancel={() => setFinishing(null)}
          onConfirm={(outcome, note) => {
            setFinishing(null);
            void state.operate({
              op: "done",
              ...(outcome === undefined ? {} : { outcome }),
              ...(note.trim() === "" ? {} : { note: note.trim() }),
            });
          }}
        />
      )}
    </>
  );
}
