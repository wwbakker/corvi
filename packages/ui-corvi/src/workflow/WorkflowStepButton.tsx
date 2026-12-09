/** The change's current workflow step, in the title row left of its phase: where the agent is,
 * and the moves the user makes most — finish the step (by one of its ways out), continue past a
 * halt, halt before what comes next, jump to another step, turn the workflow off — without opening
 * the Workflow tab. While the workflow is disabled the button stays, muted, to enable it again.
 *
 * Its first entry hands the workflow to the agent: the `workflow` action, which pastes a prompt
 * telling the agent to read the workflow and its current step through Corvi's tools, and go on. */
import { type JSX, type RefObject, useState } from "react";

import type { ChangeWorkflow } from "@corvi/contracts/change-workflow";
import { qualifiedLabelOf } from "@corvi/change-workflow/blocks";
import { edgesFrom } from "@corvi/change-workflow/validate";
import { ActionsMenu, type Action } from "../app-root/ui/ActionsMenu.tsx";
import { DoneDialog, waysToFinish } from "./WorkflowDialogs.tsx";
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
  follow,
  onMenuOpen,
  triggerRef,
}: {
  changeId: string;
  blocked?: boolean;
  /** Open the change's Workflow tab. */
  onOpen: () => void;
  /** The `workflow` action, when a scope has one: running it points the agent at the workflow.
   * When it does not fit the window you are on (a prompt for the window you are on, which is a
   * shell), it is named but disabled, with the reason. */
  follow?: { readonly label: string; readonly fits: boolean; readonly run: () => void };
  /** The menu opened: the action list is read again, so an edited action shows. */
  onMenuOpen?: () => void;
  /** The menu's button, for the leader key that opens it. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
}): JSX.Element | null {
  const state = useChangeWorkflow(changeId);
  const [finishing, setFinishing] = useState<{ outcome?: string } | null>(null);
  const workflow = state.workflow;
  if (workflow === null) return null;

  const step = workflow.steps.find((one) => one.id === workflow.current);
  const label = workflow.status === "finished" ? "Workflow finished" : (step?.label ?? workflow.current);
  const held = blocked || state.busy;

  // A finished workflow is a record: whether it is followed no longer matters, as on its tab.
  if (!workflow.active && workflow.status !== "finished") {
    return (
      <>
        <ActionsMenu
          className="workflow-step off"
          {...(triggerRef === undefined ? {} : { triggerRef })}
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
  const ways = waysToFinish(workflow).filter((way) => way.outcome !== undefined);

  const actions: Action[] = [];
  if (follow !== undefined && workflow.status !== "finished") {
    actions.push({
      label: follow.label,
      title: follow.fits
        ? "paste a prompt into this window's agent: read the workflow and its current step, and go on"
        : "Switch to an agent's window first: this prompt goes into the window you are on",
      disabled: blocked || !follow.fits,
      onSelect: follow.run,
    });
  }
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
          label: `Finish: ${way.outcome} → ${way.to ?? "not connected yet"}`,
          disabled: held || way.to === undefined,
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
          label: `Jump to ${qualifiedLabelOf(workflow, one.id)}`,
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
  // The hand-off is apart from the moves under it.
  const firstMove = follow !== undefined && workflow.status !== "finished" ? actions[1] : undefined;
  if (firstMove !== undefined) actions[1] = { ...firstMove, separated: true };

  return (
    <>
      <ActionsMenu
        className={`workflow-step ${workflow.status}`}
        {...(triggerRef === undefined ? {} : { triggerRef })}
        label={label}
        actions={actions}
        {...(onMenuOpen === undefined ? {} : { onOpen: onMenuOpen })}
      />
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
