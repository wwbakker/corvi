/**
 * The workflow graph editor: a toolbox of workflow steps on the left, the graph in the middle, and
 * an inspector for what is selected on the right. One component for both things that hold a graph
 * — a change's own workflow (with its pointer, history and moves) and a workflow template (just
 * the graph) — so the two cannot drift apart.
 *
 * It keeps no structure of its own. Every edit — a drop, a drag that ends, a connection, a rename
 * — is a new definition handed to `onChange`, and what comes back in `definition` is what is
 * drawn: the caller saves it, and a save the server refuses comes back as the old graph and a
 * problem. Only a drag in progress lives here, so the node follows the pointer before it lands.
 */
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  type DragEvent,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type {
  WorkflowBlock,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowStatus,
  WorkflowStep,
  WorkflowStepTemplateDto,
  WorkflowTemplateSummaryDto,
} from "@corvi/contracts/change-workflow";
import { endingsOf, qualifiedLabelOf } from "@corvi/change-workflow/blocks";
import { STEP_ID, type WorkflowStepPhase, type WorkflowSubagents } from "@corvi/change-workflow/model";
import { edgesFrom, outcomesOf } from "@corvi/change-workflow/validate";
import { AgentIcon, HaltIcon, TrashIcon, UserIcon, WorkflowIcon } from "../app-root/ui/icons.tsx";
import { CommitField } from "./CommitField.tsx";
import {
  OutcomeDialog,
  OutcomeSelect,
  StepOutcomes,
  anyOutcome,
  type PendingConnection,
} from "./WorkflowOutcomes.tsx";
import { blockFrames, frameAt, type BlockFrame } from "./blockFrames.ts";
import {
  END_NODE,
  START_NODE,
  addOutcome,
  addStep,
  connect,
  duplicateStep,
  edgeKey,
  endPosition,
  outcomeChoices,
  planConnection,
  removeEdge,
  removeOutcome,
  removeStep,
  renameOutcome,
  renameStepId,
  renameStepOutcome,
  startPosition,
  stepsAboveStart,
  unconnectedOutcomes,
  withBlock,
  withStep,
} from "./graph.ts";

/** The drag payload a toolbox entry carries: the workflow step's key. */
const DRAG_TYPE = "application/x-corvi-workflow-step";
/** The same for a whole workflow, dropped as a block: its template's key. */
const WORKFLOW_DRAG_TYPE = "application/x-corvi-workflow-template";

/** The empty step Corvi ships (copied into the global folder as `new`): first in the toolbox, as
 * the one to start from. */
const NEW_STEP = "new";

/** Where the agent may be told to delegate. Saying nothing leaves it both ways. */
const SUBAGENT_CHOICES: readonly {
  readonly value: WorkflowSubagents;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    value: "corvi",
    label: "Corvi's only",
    hint: "The agent delegates through Corvi's subagent tool. Claude Code and opencode cannot use their own subagents; pi and agy keep theirs and are told not to use them. Applies to agents started from now on.",
  },
  {
    value: "harness",
    label: "The harness's own only",
    hint: "The agent is not offered Corvi's subagent tool and delegates the way its harness does. Applies to agents started from now on.",
  },
  {
    value: "none",
    label: "None",
    hint: "The agent does all the work itself: it is not offered Corvi's subagent tool, and Claude Code and opencode cannot use their own subagents. pi and agy keep theirs and are told not to use them. Applies to agents started from now on.",
  },
];

const CURRENT_STAYS = "the workflow is at this step: jump elsewhere first";

/** Typing in a field is not deleting from the graph. */
const isTextEntry = (target: EventTarget): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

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
type CanvasNode = StepNode | StartNode | EndNode | FrameNode;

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

const NODE_TYPES = { step: StepNodeView, start: StartNodeView, end: EndNodeView, frame: FrameNodeView };

/** An edge drawn beside the steps instead of over them. */
const BRACKET = { type: "smoothstep", pathOptions: { offset: 36, borderRadius: 10 } };

/** The frame's node id: a block and a step may have the same id. */
const frameNodeId = (block: string): string => `__block__${block}`;

const frameNode = (frame: BlockFrame, chosen: boolean): FrameNode => ({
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

/** What the inspector shows: a step, a connection or a block's frame of the graph, or a toolbox entry
 * — the last only to read: a workflow step, or a whole workflow, is added by dragging it onto the
 * canvas. */
type Selection =
  | { kind: "step"; id: string }
  | { kind: "edge"; key: string }
  | { kind: "block"; id: string }
  | { kind: "tool"; key: string }
  | { kind: "workflow"; key: string }
  | null;
type Menu =
  { x: number; y: number; kind: "step"; id: string } | { x: number; y: number; kind: "edge"; key: string };
/** A workflow a template can have as a block, its own references and blocks filled in. */
export type WorkflowTool = WorkflowTemplateSummaryDto & { readonly definition: WorkflowDefinition };

/** A template step's reference this page cannot fill in, and why; `missing` when the file is
 * not there at all (a problem), not merely unread. */
export type UnresolvedReference = { readonly message: string; readonly missing: boolean };

export type WorkflowCanvasProps = {
  readonly definition: WorkflowDefinition;
  readonly library: readonly WorkflowStepTemplateDto[];
  readonly readOnly?: boolean;
  /** A change's workflow: where it is, and how often each step was finished. */
  readonly current?: string;
  readonly status?: WorkflowStatus;
  readonly visits?: ReadonlyMap<string, number>;
  /** A new graph to save; `false` means it was refused, and the canvas keeps what it had selected. */
  readonly onChange: (next: WorkflowDefinition) => boolean | void;
  /** A change's halt toggles through its own operation, which also releases a halt the workflow
   * is waiting at; without one it is an ordinary edit. */
  readonly onHalt?: (step: string, on: boolean) => void;
  readonly onJump?: (step: string) => void;
  /** Save a step to the workflow steps catalogue; without it the menu does not offer it. */
  readonly onSaveStep?: (step: string) => void;
  /** A workflow template: a step with `step` points to that workflow step file, so its fields are
   * the file's and read-only here, and a dropped toolbox step is added as such a reference. */
  readonly references?: boolean;
  /** Open a referenced workflow step file, to edit it there. */
  readonly onOpenStepFile?: (id: string) => void;
  /** The template steps whose reference has no content here, by id, with why: the step file is
   * missing, or not read (yet, or on this page). They are neither copied nor saved to the
   * catalogue, which would make an empty step of a placeholder. */
  readonly unresolvedReferences?: ReadonlyMap<string, UnresolvedReference>;
  /** A workflow template: the workflows its toolbox offers as a block. */
  readonly workflows?: readonly WorkflowTool[];
  /** Under the inspector: a change's history. */
  readonly aside?: ReactNode;
};

export function WorkflowCanvas(props: WorkflowCanvasProps): JSX.Element {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}

const NO_WORKFLOWS: readonly WorkflowTool[] = [];

function CanvasInner({
  definition,
  library,
  readOnly = false,
  current,
  status,
  visits,
  onChange,
  onHalt,
  onJump,
  onSaveStep,
  references = false,
  onOpenStepFile,
  unresolvedReferences,
  workflows = NO_WORKFLOWS,
  aside,
}: WorkflowCanvasProps): JSX.Element {
  const flow = useReactFlow<CanvasNode, Edge>();
  const [selection, setSelection] = useState<Selection>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [pending, setPending] = useState<PendingConnection | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const built = useMemo<CanvasNode[]>(() => {
    const steps: CanvasNode[] = definition.steps.map((step) => {
      const inner = workflows.find((one) => one.id === step.workflow)?.definition;
      return {
        id: step.id,
        type: "step",
        position: step.position,
        selected: selection?.kind === "step" && selection.id === step.id,
        data: {
          step,
          reference: references ? step.step : undefined,
          copy: references && step.step === undefined && step.workflow === undefined,
          inner,
          unconnected: unconnectedOutcomes(definition, step, inner),
          current: step.id === current,
          status,
          visits: visits?.get(step.id) ?? 0,
        },
      };
    });
    const ends = definition.edges.some((edge) => edge.to === undefined);
    const start: CanvasNode = {
      id: START_NODE,
      type: "start",
      position: startPosition(definition),
      data: {},
      draggable: false,
    };
    // The end node is always offered while editing, so a step can be connected to it; a read-only
    // graph shows it only when something ends there.
    return ends || !readOnly
      ? [
          start,
          ...steps,
          { id: END_NODE, type: "end", position: endPosition(definition), data: {}, draggable: false },
        ]
      : [start, ...steps];
  }, [definition, current, status, visits, readOnly, selection, references, workflows]);
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>(built);
  // A node keeps its measured size: without it React Flow takes every arrow away until it has measured
  // again, and an arrow just clicked loses the focus its Delete key needs.
  useEffect(
    () =>
      setNodes((before) => {
        const measured = new Map(before.map((node) => [node.id, node.measured]));
        return built.map((node) => {
          const size = measured.get(node.id);
          return size === undefined ? node : { ...node, measured: size };
        });
      }),
    [built, setNodes],
  );
  // Drawn from the nodes as they are now, so a frame follows a step while it is dragged.
  const frames = useMemo(() => blockFrames(definition, nodes), [definition, nodes]);
  const drawn = useMemo<CanvasNode[]>(
    () => [
      ...frames.map((frame) =>
        frameNode(frame, selection?.kind === "block" && selection.id === frame.block.id),
      ),
      ...nodes,
    ],
    [frames, nodes, selection],
  );

  const edges = useMemo<Edge[]>(() => {
    const start = definition.steps.find((step) => step.id === definition.start);
    // With steps between Start and its step, the line goes around them: straight down it would seem to lead to
    // the first one it meets.
    const around = stepsAboveStart(definition).length > 0;
    const begin: Edge[] =
      start === undefined
        ? []
        : [
            {
              id: START_NODE,
              source: START_NODE,
              target: start.id,
              sourceHandle: "out",
              targetHandle: around ? "back-in" : "in",
              ...(around ? BRACKET : {}),
              markerEnd: { type: MarkerType.ArrowClosed },
              // Moved by connecting Start to another step, never deleted.
              selectable: false,
              focusable: false,
            },
          ];
    return [
      ...begin,
      ...definition.edges.map((edge) => {
        const key = edgeKey(edge);
        const from = definition.steps.find((step) => step.id === edge.from);
        const to = edge.to === undefined ? undefined : definition.steps.find((step) => step.id === edge.to);
        const back = from !== undefined && to !== undefined && to.position.y <= from.position.y;
        // Two outcomes to the same step are one line: their names go under each other.
        const row = definition.edges
          .filter((one) => one.from === edge.from && one.to === edge.to)
          .findIndex((one) => edgeKey(one) === key);
        const labelRow = { transform: `translateY(${row * 18}px)` };
        return {
          id: key,
          source: edge.from,
          target: edge.to ?? END_NODE,
          sourceHandle: back ? "back-out" : "out",
          targetHandle: back ? "back-in" : "in",
          ...(back ? BRACKET : {}),
          ...(edge.outcome === undefined ? {} : { label: edge.outcome }),
          ...(row > 0 ? { labelStyle: labelRow, labelBgStyle: labelRow } : {}),
          markerEnd: { type: MarkerType.ArrowClosed },
          selected: selection?.kind === "edge" && selection.key === key,
          className: edge.from === current ? "from-current" : undefined,
        };
      }),
    ];
  }, [definition, selection, current]);

  useEffect(() => {
    if (menu === null) return;
    const close = (e: MouseEvent | KeyboardEvent): void => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e instanceof MouseEvent && menuRef.current?.contains(e.target as globalThis.Node)) return;
      setMenu(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close, true);
    };
  }, [menu]);

  const stepById = (id: string): WorkflowStep | undefined => definition.steps.find((step) => step.id === id);
  const innerOf = (step: WorkflowStep | undefined): WorkflowDefinition | undefined =>
    step?.workflow === undefined ? undefined : workflows.find((one) => one.id === step.workflow)?.definition;
  const isReference = (step: WorkflowStep): boolean =>
    references && (step.step !== undefined || step.workflow !== undefined);
  // The step a change's workflow is at can't be removed: the pointer would point at nothing.
  const removable = (id: string): boolean => id !== current;

  /** Every way of deleting asks first: a step carries instructions someone wrote. */
  const deleteStep = (id: string): void => {
    if (!removable(id)) {
      setRefusal(`"${labelOf(id)}": ${CURRENT_STAYS}`);
      return;
    }
    if (!window.confirm(`Delete the step "${labelOf(id)}"?`)) return;
    if (onChange(removeStep(definition, id)) !== false) setSelection(null);
  };

  /** Every connection delete asks first. From a step's "Ways out" the step stays selected. */
  const deleteEdge = (key: string, keepSelection = false): void => {
    const edge = definition.edges.find((one) => edgeKey(one) === key);
    const name = edge === undefined ? "this connection" : `${labelOf(edge.from)} → ${labelOf(edge.to)}`;
    if (!window.confirm(`Delete the connection ${name}?`)) return;
    if (onChange(removeEdge(definition, key)) !== false && !keepSelection) setSelection(null);
  };

  /** Delete (or Backspace) removes what is selected on the graph, as the menus do. */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (readOnly || (event.key !== "Delete" && event.key !== "Backspace") || isTextEntry(event.target))
      return;
    if (selection?.kind === "step") deleteStep(selection.id);
    else if (selection?.kind === "edge") deleteEdge(selection.key);
    else return;
    event.preventDefault();
  };

  const toggleHalt = (id: string): void => {
    const step = stepById(id);
    if (step === undefined || isReference(step)) return;
    if (onHalt) onHalt(id, !step.halt);
    else onChange(withStep(definition, id, (one) => ({ ...one, halt: !one.halt })));
  };

  const [refusal, setRefusal] = useState<string | null>(null);
  // A changed graph may be what the refusal asked for.
  useEffect(() => setRefusal(null), [definition]);
  const startConnection = (from: string, to: string | undefined): void => {
    const step = stepById(from);
    if (step === undefined) return;
    const plan = planConnection(definition, step, innerOf(step));
    if (plan.kind === "full") {
      setRefusal(
        step.workflow !== undefined
          ? `"${step.label}" has no other way out: a block has one for each outcome its workflow ends with`
          : `"${step.label}" has a way out for each of its outcomes: give it another outcome first`,
      );
      return;
    }
    setRefusal(null);
    if (plan.kind === "connect") {
      onChange(connect(definition, from, to, plan));
      return;
    }
    setPending({
      from,
      to,
      existing: plan.existing,
      ...(plan.outcomes === undefined ? {} : { outcomes: plan.outcomes }),
      ...(plan.any ? { any: anyOutcome(step.workflow !== undefined) } : {}),
    });
  };

  /** The workflow has one start, so a new one takes the old one's place. */
  const makeStart = (id: string): void => {
    setRefusal(null);
    if (id !== definition.start) onChange({ ...definition, start: id });
  };

  const onConnect = (connection: Connection): void => {
    if (readOnly || connection.source === END_NODE) return;
    if (connection.source === START_NODE) {
      if (connection.target === END_NODE) setRefusal("Start leads to a step: a workflow has at least one");
      else makeStart(connection.target);
      return;
    }
    startConnection(connection.source, connection.target === END_NODE ? undefined : connection.target);
  };

  const add = (template: WorkflowStepTemplateDto, position: { x: number; y: number }): void => {
    // A template points to the step file; a change's workflow copies it and remembers where from.
    // A step file whose name is not a step id cannot be pointed to: that drop is a plain copy.
    // Dropped inside a block's frame, it is one of that block's steps.
    const block = frameAt(frames, position)?.block.id;
    const added = addStep(
      definition,
      {
        ...template,
        ...(STEP_ID.test(template.id) ? { step: template.id } : {}),
        ...(block === undefined ? {} : { block }),
      },
      position,
    );
    onChange(added.definition);
    setSelection({ kind: "step", id: added.id });
  };

  const addWorkflow = (tool: WorkflowTool, position: { x: number; y: number }): void => {
    const block = frameAt(frames, position)?.block.id;
    const added = addStep(
      definition,
      {
        id: tool.id,
        workflow: tool.id,
        ...(block === undefined ? {} : { block }),
        label: tool.label,
        kind: "agent",
        halt: false,
        instructions: "",
      },
      position,
    );
    onChange(added.definition);
    setSelection({ kind: "step", id: added.id });
  };

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    if (readOnly) return;
    const position = flow.screenToFlowPosition({ x: event.clientX - 80, y: event.clientY - 20 });
    const template = library.find((one) => one.key === event.dataTransfer.getData(DRAG_TYPE));
    if (template !== undefined) return add(template, position);
    const workflow = workflows.find((one) => one.key === event.dataTransfer.getData(WORKFLOW_DRAG_TYPE));
    if (workflow !== undefined) addWorkflow(workflow, position);
  };

  const selectedStep = selection?.kind === "step" ? stepById(selection.id) : undefined;
  const selectedTool =
    selection?.kind === "tool" ? library.find((one) => one.key === selection.key) : undefined;
  const selectedWorkflow =
    selection?.kind === "workflow" ? workflows.find((one) => one.key === selection.key) : undefined;
  const selectedBlock =
    selection?.kind === "block" ? definition.blocks?.find((one) => one.id === selection.id) : undefined;
  const tools = [...library].sort((a, b) => Number(b.id === NEW_STEP) - Number(a.id === NEW_STEP));
  const selectedEdge =
    selection?.kind === "edge" ? definition.edges.find((edge) => edgeKey(edge) === selection.key) : undefined;
  const selectedEdgeStep = selectedEdge === undefined ? undefined : stepById(selectedEdge.from);
  const selectedEdgeChoices =
    selectedEdgeStep === undefined ? undefined : outcomeChoices(selectedEdgeStep, innerOf(selectedEdgeStep));
  const nameWayOut = (edge: WorkflowEdge, name: string): void => {
    const next = renameOutcome(definition, edgeKey(edge), name);
    if (onChange(next) === false) return;
    const moved = next.edges.find(
      (one) => one.from === edge.from && one.to === edge.to && (one.outcome ?? "") === name.trim(),
    );
    if (moved) setSelection({ kind: "edge", key: edgeKey(moved) });
  };
  const labelOf = (id: string | undefined): string =>
    id === undefined ? "End" : (stepById(id)?.label ?? id);

  return (
    <div className={`workflow-editor${readOnly ? " read-only" : ""}`}>
      {!readOnly && (
        <aside className="workflow-toolbox" aria-label="workflow steps">
          <h4>Workflow steps</h4>
          <p className="hint">Drag one onto the canvas to add it; click one to see what it does.</p>
          {tools.map((template) => (
            <button
              type="button"
              key={template.key}
              className={`workflow-tool${selection?.kind === "tool" && selection.key === template.key ? " selected" : ""}`}
              draggable
              title={`${template.key}${template.sourceLabel ? ` (${template.sourceLabel})` : ""}`}
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, template.key);
                e.dataTransfer.effectAllowed = "copy";
              }}
              onClick={() => setSelection({ kind: "tool", key: template.key })}
            >
              {template.kind === "user" ? <UserIcon title="user step" /> : <AgentIcon title="agent step" />}
              <span className="label">{template.label}</span>
              <span className="source">{template.source}</span>
            </button>
          ))}
          {workflows.length > 0 && (
            <>
              <h4>Workflows</h4>
              <p className="hint">Drag one onto the canvas to have all its steps here as one block.</p>
              {workflows.map((tool) => (
                <button
                  type="button"
                  key={tool.key}
                  className={`workflow-tool${selectedWorkflow?.key === tool.key ? " selected" : ""}`}
                  draggable
                  title={`${tool.key}${tool.sourceLabel ? ` (${tool.sourceLabel})` : ""}`}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(WORKFLOW_DRAG_TYPE, tool.key);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  onClick={() => setSelection({ kind: "workflow", key: tool.key })}
                >
                  <WorkflowIcon title="workflow" />
                  <span className="label">{tool.label}</span>
                  <span className="source">{tool.source}</span>
                </button>
              ))}
            </>
          )}
        </aside>
      )}
      <div
        className="workflow-canvas"
        onKeyDown={onKeyDown}
        onDragOver={(e) => {
          if (readOnly) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={onDrop}
      >
        <ReactFlow<CanvasNode, Edge>
          nodes={drawn}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onNodeDragStop={(_event, _node, dragged) => {
            let next = definition;
            for (const node of dragged) {
              if (node.type !== "step") continue;
              const position = { x: Math.round(node.position.x), y: Math.round(node.position.y) };
              const step = stepById(node.id);
              if (step === undefined || (step.position.x === position.x && step.position.y === position.y))
                continue;
              next = withStep(next, node.id, (one) => ({ ...one, position }));
            }
            if (next !== definition) onChange(next);
          }}
          onConnect={onConnect}
          onNodeClick={(_event, node) =>
            setSelection(
              node.type === "step"
                ? { kind: "step", id: node.id }
                : node.type === "frame"
                  ? { kind: "block", id: node.data.block.id }
                  : null,
            )
          }
          onEdgeClick={(_event, edge) =>
            setSelection(edge.id === START_NODE ? null : { kind: "edge", key: edge.id })
          }
          onPaneClick={() => {
            setSelection(null);
            setMenu(null);
            setRefusal(null);
          }}
          onNodeContextMenu={(event, node) => {
            event.preventDefault();
            // Read-only, the only item is the jump, which the current step does not offer.
            if (node.type !== "step" || (readOnly && (onJump === undefined || node.id === current))) return;
            setSelection({ kind: "step", id: node.id });
            setMenu({ x: event.clientX, y: event.clientY, kind: "step", id: node.id });
          }}
          onEdgeContextMenu={(event, edge) => {
            event.preventDefault();
            if (readOnly || edge.id === START_NODE) return;
            setSelection({ kind: "edge", key: edge.id });
            setMenu({ x: event.clientX, y: event.clientY, kind: "edge", key: edge.id });
          }}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          deleteKeyCode={null}
          fitView
          fitViewOptions={{ padding: "8%", maxZoom: 1 }}
          minZoom={0.3}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={20} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
        {refusal && (
          <p className="workflow-refusal error" role="alert">
            {refusal}
          </p>
        )}
        {menu !== null && (
          <div
            className="menu-items workflow-menu"
            ref={menuRef}
            style={{ left: menu.x, top: menu.y }}
            role="menu"
          >
            {menu.kind === "step" ? (
              <StepMenu
                step={stepById(menu.id)}
                readOnly={readOnly}
                reference={references}
                isStart={menu.id === definition.start}
                removable={removable(menu.id)}
                onClose={() => setMenu(null)}
                onHalt={() => toggleHalt(menu.id)}
                onJump={onJump && menu.id !== current ? () => onJump(menu.id) : undefined}
                onStart={() => makeStart(menu.id)}
                onDuplicate={() => onChange(duplicateStep(definition, menu.id))}
                onSave={
                  onSaveStep &&
                  unresolvedReferences?.has(menu.id) !== true &&
                  stepById(menu.id)?.workflow === undefined
                    ? () => onSaveStep(menu.id)
                    : undefined
                }
                onEnd={() => startConnection(menu.id, undefined)}
                onDelete={() => {
                  setMenu(null);
                  deleteStep(menu.id);
                }}
              />
            ) : (
              <button
                type="button"
                className="separated"
                onClick={() => {
                  // The menu closes first, so it is not left open behind the question.
                  setMenu(null);
                  deleteEdge(menu.key);
                }}
              >
                Delete connection
              </button>
            )}
          </div>
        )}
      </div>
      <aside className="workflow-inspector" aria-label="inspector">
        {selectedStep !== undefined ? (
          <StepInspector
            key={selectedStep.id}
            step={selectedStep}
            definition={definition}
            readOnly={readOnly}
            reference={isReference(selectedStep) ? selectedStep.step : undefined}
            copy={references && selectedStep.step === undefined && selectedStep.workflow === undefined}
            inner={innerOf(selectedStep)}
            unresolved={unresolvedReferences?.get(selectedStep.id)}
            canSave={onSaveStep !== undefined}
            onOpenStepFile={onOpenStepFile}
            labelOf={labelOf}
            onHalt={() => toggleHalt(selectedStep.id)}
            onChange={(next) => {
              if (onChange(next) === false) return;
              const renamed = next.steps.find((step) => !definition.steps.some((old) => old.id === step.id));
              if (renamed) setSelection({ kind: "step", id: renamed.id });
            }}
            onEnd={() => startConnection(selectedStep.id, undefined)}
            onDelete={() => deleteStep(selectedStep.id)}
            onDeleteEdge={(key) => deleteEdge(key, true)}
            {...(removable(selectedStep.id) ? {} : { unremovable: CURRENT_STAYS })}
          />
        ) : selectedTool !== undefined ? (
          <ToolPreview tool={selectedTool} readOnly={readOnly} references={references} />
        ) : selectedWorkflow !== undefined ? (
          <section className="workflow-tool-preview">
            <h4>{selectedWorkflow.label}</h4>
            <p className="hint">
              {selectedWorkflow.key}
              {selectedWorkflow.sourceLabel ? ` (${selectedWorkflow.sourceLabel})` : ""} — drag it onto the
              canvas to add it as a block: this template points to that one.
            </p>
            <WorkflowContents definition={selectedWorkflow.definition} />
          </section>
        ) : selectedBlock !== undefined ? (
          <section>
            <h4>{selectedBlock.label}</h4>
            <p className="hint">
              Steps copied in together from the workflow template <code>{selectedBlock.workflow}</code>.
              Changing them here does not change that template.
            </p>
            <label>
              Name
              <CommitField
                label="block name"
                value={selectedBlock.label}
                disabled={readOnly}
                onCommit={(label) =>
                  onChange(
                    withBlock(definition, selectedBlock.id, (one) => ({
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
                value={selectedBlock.instructions}
                disabled={readOnly}
                onCommit={(instructions) =>
                  onChange(withBlock(definition, selectedBlock.id, (one) => ({ ...one, instructions })))
                }
              />
            </label>
          </section>
        ) : selectedEdge !== undefined ? (
          <section>
            <div className="workflow-inspector-title">
              <h4>
                {labelOf(selectedEdge.from)} → {labelOf(selectedEdge.to)}
              </h4>
              {!readOnly && (
                <button
                  type="button"
                  className="icon"
                  aria-label="Delete connection"
                  title="Delete this connection (or press Delete)"
                  onClick={() => deleteEdge(edgeKey(selectedEdge))}
                >
                  <TrashIcon title="Delete connection" />
                </button>
              )}
            </div>
            <label>
              Outcome
              {selectedEdgeChoices === undefined ? (
                <CommitField
                  label="outcome"
                  value={selectedEdge.outcome ?? ""}
                  disabled={readOnly}
                  placeholder="needed when the step has several ways out"
                  onCommit={(name) => nameWayOut(selectedEdge, name)}
                />
              ) : (
                <OutcomeSelect
                  value={selectedEdge.outcome}
                  taken={edgesFrom(definition, selectedEdge.from)
                    .filter((edge) => edge !== selectedEdge)
                    .map((edge) => edge.outcome)}
                  outcomes={selectedEdgeChoices}
                  any={anyOutcome(selectedEdgeStep?.workflow !== undefined)}
                  disabled={readOnly}
                  onChange={(name) => nameWayOut(selectedEdge, name)}
                />
              )}
            </label>
          </section>
        ) : (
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
              Select a step or a connection to edit it, and press Delete to remove it. Drag from a step's
              bottom handle to another step, or to End, to connect them, and from Start to the step the
              workflow begins with; right-click a step for more.
            </p>
          </section>
        )}
        {aside}
      </aside>
      {pending !== null && (
        <OutcomeDialog
          pending={pending}
          taken={edgesFrom(definition, pending.from).flatMap((edge) =>
            edge.outcome === undefined ? [] : [edge.outcome],
          )}
          labelOf={labelOf}
          onCancel={() => setPending(null)}
          onConfirm={(outcome, existing) => {
            const step = stepById(pending.from);
            onChange(
              connect(definition, pending.from, pending.to, {
                outcome,
                ...(existing === undefined ? {} : { existing }),
                // A template's reference has the outcomes its file lists; any other step lists its own.
                list: step !== undefined && !isReference(step),
              }),
            );
            setPending(null);
          }}
        />
      )}
    </div>
  );
}

function StepMenu({
  step,
  readOnly,
  reference,
  isStart,
  removable,
  onClose,
  onHalt,
  onJump,
  onStart,
  onDuplicate,
  onSave,
  onEnd,
  onDelete,
}: {
  step: WorkflowStep | undefined;
  readOnly: boolean;
  /** A template, where a step with `step` takes its halt from the step file. */
  reference: boolean;
  isStart: boolean;
  removable: boolean;
  onClose: () => void;
  onHalt: () => void;
  onJump: (() => void) | undefined;
  onStart: () => void;
  onDuplicate: () => void;
  onSave: (() => void) | undefined;
  onEnd: () => void;
  onDelete: () => void;
}): JSX.Element | null {
  if (step === undefined) return null;
  const item = (
    label: string,
    run: () => void,
    options: { disabled?: boolean; title?: string; separated?: boolean } = {},
  ): JSX.Element => (
    <button
      type="button"
      role="menuitem"
      disabled={options.disabled}
      title={options.title}
      className={options.separated ? "separated" : undefined}
      onClick={() => {
        onClose();
        run();
      }}
    >
      {label}
    </button>
  );
  return (
    <>
      {onJump && item("Jump here", onJump, { title: "move the workflow to this step, ignoring halts" })}
      {!readOnly &&
        !(reference && (step.step !== undefined || step.workflow !== undefined)) &&
        item(step.halt ? "Don't halt before this step" : "Halt before this step", onHalt)}
      {!readOnly && !isStart && item("Make this the start", onStart)}
      {!readOnly && item("Connect to End", onEnd)}
      {!readOnly && item("Duplicate", onDuplicate)}
      {onSave &&
        item("Save to catalogue…", onSave, {
          title: "save this step as a workflow step, which every workflow's toolbox offers",
        })}
      {!readOnly &&
        item("Delete step", onDelete, {
          separated: true,
          disabled: !removable,
          ...(removable ? {} : { title: CURRENT_STAYS }),
        })}
    </>
  );
}

function StepInspector({
  step,
  definition,
  readOnly,
  reference,
  copy,
  inner,
  unresolved,
  canSave,
  onOpenStepFile,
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
function WorkflowContents({ definition }: { definition: WorkflowDefinition }): JSX.Element {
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
function PhaseSelect({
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

/** A toolbox entry, read before it is used: what dragging it onto the canvas would add. */
function ToolPreview({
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
