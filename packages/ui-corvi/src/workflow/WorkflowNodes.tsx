/** The canvas's nodes: a step, Start, End, and the frame around a block's steps. */
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import type { JSX } from "react";

import type {
  WorkflowBlock,
  WorkflowDefinition,
  WorkflowStatus,
  WorkflowStep,
} from "@corvi/contracts/change-workflow";
import { AgentIcon, HaltIcon, UserIcon, WorkflowIcon } from "../app-root/ui/icons.tsx";
import type { BlockFrame } from "./blockFrames.ts";

type StepData = {
  readonly step: WorkflowStep;
  /** The workflow step file this template step points to. */
  readonly reference: string | undefined;
  /** A template step written out in full: the template's own copy. */
  readonly copy: boolean;
  /** The workflow a block stands for, when it is known here. */
  readonly inner: WorkflowDefinition | undefined;
  /** Its outcomes that lead nowhere yet. */
  readonly unconnected: readonly string[];
  readonly current: boolean;
  readonly status: WorkflowStatus | undefined;
  readonly visits: number;
};
type StepNode = Node<StepData, "step">;
type StartNode = Node<Record<string, never>, "start">;
type EndNode = Node<Record<string, never>, "end">;
type FrameNode = Node<{ readonly block: WorkflowBlock; readonly chosen: boolean }, "frame">;
export type CanvasNode = StepNode | StartNode | EndNode | FrameNode;

const stepCount = (definition: WorkflowDefinition): string =>
  `${definition.steps.length} step${definition.steps.length === 1 ? "" : "s"}`;

function StepNodeView({ data, selected }: NodeProps<StepNode>): JSX.Element {
  const { step, reference, copy, inner, unconnected, current, status, visits } = data;
  const classes = [
    "workflow-node",
    step.workflow === undefined ? step.kind : "block",
    current ? `current ${status ?? ""}` : "",
    selected ? "selected" : "",
  ].filter((name) => name !== "");
  return (
    <div className={classes.join(" ")} data-step={step.id}>
      <Handle type="target" position={Position.Top} id="in" />
      {/* A way back up the graph (a review that sends the work back) enters and leaves on the
          right, so it draws as a bracket beside the steps rather than over the way down. */}
      <Handle type="target" position={Position.Right} id="back-in" className="back" />
      <Handle type="source" position={Position.Right} id="back-out" className="back" />
      {step.halt && (
        <span className="halt" title="halts before this step: the user says continue">
          <HaltIcon title="halt before" />
        </span>
      )}
      <div className="title">
        {step.workflow !== undefined ? (
          <WorkflowIcon title="workflow" />
        ) : step.kind === "user" ? (
          <UserIcon title="user step" />
        ) : (
          <AgentIcon title="agent step" />
        )}
        <span className="label">{step.label}</span>
      </div>
      <div className="meta">
        <span className="id">{step.id}</span>
        {reference !== undefined && (
          <span className="tag" title={`the workflow step "${reference}": its file says what this step does`}>
            ↗ {reference}
          </span>
        )}
        {step.workflow !== undefined && (
          <span
            className="tag"
            title={`the workflow template "${step.workflow}": its file says which steps this block has`}
          >
            ↗ {step.workflow}
          </span>
        )}
        {inner !== undefined && <span className="tag">{stepCount(inner)}</span>}
        {copy && (
          <span
            className="tag copy"
            title="written out in this template: Save to catalogue… makes it a workflow step this template points to"
          >
            copy
          </span>
        )}
        {visits > 0 && (
          <span className="tag done" title={`finished ${visits}×`}>
            ✓{visits > 1 ? ` ×${visits}` : ""}
          </span>
        )}
        {current && (
          <span className="tag now">
            {status === "waiting" ? "halted here" : status === "finished" ? "finished" : "now"}
          </span>
        )}
      </div>
      {unconnected.length > 0 && (
        <div className="meta open">
          {unconnected.map((outcome) => (
            <span
              key={outcome}
              className="tag unconnected"
              title={`the outcome "${outcome}" is not connected: draw an arrow for it, or the step cannot be finished with it`}
            >
              {outcome} → ?
            </span>
          ))}
        </div>
      )}
      <Handle type="source" position={Position.Bottom} id="out" />
    </div>
  );
}

function StartNodeView(): JSX.Element {
  return (
    <div className="workflow-terminal" data-terminal="start">
      Start
      <Handle type="source" position={Position.Bottom} id="out" />
    </div>
  );
}

function EndNodeView(): JSX.Element {
  return (
    <div className="workflow-terminal" data-terminal="end">
      <Handle type="target" position={Position.Top} id="in" />
      End
    </div>
  );
}

/** The frame around the steps that came in as one block. Only its name takes the pointer: the canvas
 * and the steps under the rest stay within reach. */
function FrameNodeView({ data }: NodeProps<FrameNode>): JSX.Element {
  return (
    <div className={`workflow-frame${data.chosen ? " selected" : ""}`} data-block={data.block.id}>
      <button type="button" title={`the steps of the workflow "${data.block.workflow}"`}>
        {data.block.label}
      </button>
    </div>
  );
}

export const NODE_TYPES = {
  step: StepNodeView,
  start: StartNodeView,
  end: EndNodeView,
  frame: FrameNodeView,
};

/** An edge drawn beside the steps instead of over them. */
export const BRACKET = { type: "smoothstep", pathOptions: { offset: 36, borderRadius: 10 } };

/** The frame's node id: a block and a step may have the same id. */
const frameNodeId = (block: string): string => `__block__${block}`;

export const frameNode = (frame: BlockFrame, chosen: boolean): FrameNode => ({
  id: frameNodeId(frame.block.id),
  type: "frame",
  position: { x: frame.x, y: frame.y },
  width: frame.width,
  height: frame.height,
  // Not React Flow's own selection: that raises a node, and the frame would cover its steps.
  data: { block: frame.block, chosen },
  selectable: false,
  draggable: false,
  connectable: false,
  // Behind the steps, and an inner block's frame in front of the one around it.
  zIndex: frame.depth - 100,
  style: { pointerEvents: "none" },
});
