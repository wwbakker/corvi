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
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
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
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowStatus,
  WorkflowStep,
  WorkflowStepTemplateDto,
} from "@corvi/contracts/change-workflow";
import { STEP_ID } from "@corvi/change-workflow/model";
import { nameOf } from "@corvi/markdown/scoped";
import { edgesFrom } from "@corvi/change-workflow/validate";
import { takesTyping } from "../app-root/keyboard/takesTyping.ts";
import { AgentIcon, TrashIcon, UserIcon, WorkflowIcon } from "../app-root/ui/icons.tsx";
import { StepInspector, type UnresolvedReference } from "./StepInspector.tsx";
import {
  BlockInspector,
  ConnectionInspector,
  TemplatePreview,
  ToolPreview,
  WorkflowSettings,
  type WorkflowTool,
} from "./WorkflowInspectors.tsx";
import { BRACKET, NODE_TYPES, frameNode, type CanvasNode } from "./WorkflowNodes.tsx";
import { OutcomeDialog, anyOutcome, type PendingConnection } from "./WorkflowOutcomes.tsx";
import { blockFrames, frameAt } from "./blockFrames.ts";
import {
  END_NODE,
  START_NODE,
  addStep,
  connect,
  duplicateStep,
  edgeKey,
  endPosition,
  outcomeChoices,
  planConnection,
  removeEdge,
  removeSteps,
  renameOutcome,
  startPosition,
  stepsAboveStart,
  unconnectedOutcomes,
  withStep,
} from "./graph.ts";

/** The drag payload a toolbox entry carries: the workflow step's key. */
const DRAG_TYPE = "application/x-corvi-workflow-step";
/** The same for a whole workflow, dropped as a block: its template's key. */
const WORKFLOW_DRAG_TYPE = "application/x-corvi-workflow-template";

/** The empty step Corvi ships (`builtin:new`): first in the toolbox,
 * as the one to start from. A step is that one by its name, wherever its folder. */
const NEW_STEP = "new";
const isNewStep = (id: string): boolean => nameOf(id) === NEW_STEP;

const CURRENT_STAYS = "the workflow is at this step: jump elsewhere first";

const EXTRACT_LABEL = "Make a template of these steps…";

/** A step added to the chosen ones, or taken out of them: what Ctrl-, ⌘- or Shift-click does. */
const toggled = (selection: Selection, id: string): Selection => {
  const before =
    selection?.kind === "steps" ? selection.ids : selection?.kind === "step" ? [selection.id] : [];
  const ids = before.includes(id) ? before.filter((one) => one !== id) : [...before, id];
  const [only] = ids;
  return ids.length === 0
    ? null
    : ids.length === 1 && only !== undefined
      ? { kind: "step", id: only }
      : { kind: "steps", ids };
};

/** Several chosen steps: which, and what can be done with them together. */
function StepsInspector({
  steps,
  onExtract,
  onDelete,
  unremovable,
}: {
  steps: readonly WorkflowStep[];
  onExtract: (() => void) | undefined;
  onDelete: () => void;
  /** Why they cannot be deleted, when one of them cannot. */
  unremovable: string | undefined;
}): JSX.Element {
  return (
    <section>
      <div className="workflow-inspector-title">
        <h4>{steps.length} steps</h4>
        <button
          type="button"
          className="icon"
          aria-label="Delete steps"
          disabled={unremovable !== undefined}
          title={unremovable ?? "Delete these steps (or press Delete)"}
          onClick={onDelete}
        >
          <TrashIcon title="Delete steps" />
        </button>
      </div>
      <div className="workflow-contents">
        <ul>
          {steps.map((step) => (
            <li key={step.id}>{step.label}</li>
          ))}
        </ul>
      </div>
      {onExtract && (
        <>
          <p className="hint">
            Save them as a workflow template of their own, with a block pointing to it in their place: their
            connections become the block's.
          </p>
          <div className="actions">
            <button type="button" onClick={onExtract}>
              {EXTRACT_LABEL}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** What the inspector shows: a step, a connection or a block's frame of the graph, or a toolbox entry
 * — the last only to read: a workflow step, or a whole workflow, is added by dragging it onto the
 * canvas. */
type Selection =
  | { kind: "step"; id: string }
  /** Several steps, chosen together to be deleted or made a template of. */
  | { kind: "steps"; ids: readonly string[] }
  | { kind: "edge"; key: string }
  | { kind: "block"; id: string }
  | { kind: "tool"; key: string }
  | { kind: "workflow"; key: string }
  | null;
type Menu =
  | { x: number; y: number; kind: "step"; id: string }
  | { x: number; y: number; kind: "steps"; ids: readonly string[] }
  | { x: number; y: number; kind: "edge"; key: string };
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
  /** Open the workflow template a block points to (by id), to edit it there. */
  readonly onOpenTemplate?: (id: string) => void;
  /** Write a block (by step id) out in place: its template's steps, kept in this template. */
  readonly onWriteOutBlock?: (step: string) => void;
  /** Make a template of several steps (by id), with a block pointing to it in their place; answers
   * why not when they cannot be one block, which the canvas says. Without it, it is not offered. */
  readonly onExtractTemplate?: (steps: readonly string[]) => string | undefined;
  /** The template steps whose reference has no content here, by id, with why: the step file is
   * missing, or not read (yet, or on this page). They are neither copied nor saved to the
   * catalogue, which would make an empty step of a placeholder. */
  readonly unresolvedReferences?: ReadonlyMap<string, UnresolvedReference>;
  /** A workflow template: the workflows its toolbox offers as a block. */
  readonly workflows?: readonly WorkflowTool[];
  /** What is said of the graph, over the canvas's top edge: it comes and goes without moving the steps. */
  readonly messages?: ReactNode;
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
  onOpenTemplate,
  onWriteOutBlock,
  onExtractTemplate,
  unresolvedReferences,
  workflows = NO_WORKFLOWS,
  messages,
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
        selected:
          (selection?.kind === "step" && selection.id === step.id) ||
          (selection?.kind === "steps" && selection.ids.includes(step.id)),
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
  const deleteSteps = (ids: readonly string[]): void => {
    const stays = ids.find((id) => !removable(id));
    if (stays !== undefined) {
      setRefusal(`"${labelOf(stays)}": ${CURRENT_STAYS}`);
      return;
    }
    const names = ids.map((id) => `"${labelOf(id)}"`).join(", ");
    const asked =
      ids.length === 1 ? `Delete the step ${names}?` : `Delete these ${ids.length} steps: ${names}?`;
    if (!window.confirm(asked)) return;
    if (onChange(removeSteps(definition, ids)) !== false) setSelection(null);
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
    if (readOnly || (event.key !== "Delete" && event.key !== "Backspace")) return;
    // Typing in a field is not deleting from the graph.
    if (event.target instanceof Element && takesTyping(event.target)) return;
    if (selectedSteps.length > 0) deleteSteps(selectedSteps.map((step) => step.id));
    else if (selection?.kind === "step") deleteSteps([selection.id]);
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

  const extract = (ids: readonly string[]): void => {
    const refused = onExtractTemplate?.(ids);
    setRefusal(refused === undefined ? null : `These steps cannot be one block: ${refused}`);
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
  const selectedSteps =
    selection?.kind === "steps"
      ? selection.ids.flatMap((id) => {
          const step = stepById(id);
          return step === undefined ? [] : [step];
        })
      : [];
  const selectedTool =
    selection?.kind === "tool" ? library.find((one) => one.key === selection.key) : undefined;
  const selectedWorkflow =
    selection?.kind === "workflow" ? workflows.find((one) => one.key === selection.key) : undefined;
  const selectedBlock =
    selection?.kind === "block" ? definition.blocks?.find((one) => one.id === selection.id) : undefined;
  const tools = [...library].sort((a, b) => Number(isNewStep(b.id)) - Number(isNewStep(a.id)));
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
          onNodeClick={(event, node) => {
            // Read-only, there is nothing to choose several for: a modifier-click is any click.
            if (!readOnly && node.type === "step" && (event.ctrlKey || event.metaKey || event.shiftKey)) {
              setSelection(toggled(selection, node.id));
              return;
            }
            setSelection(
              node.type === "step"
                ? { kind: "step", id: node.id }
                : node.type === "frame"
                  ? { kind: "block", id: node.data.block.id }
                  : null,
            );
          }}
          onSelectionEnd={() => {
            // A box drawn with Shift held: the steps inside it.
            if (readOnly) return;
            const ids = flow
              .getNodes()
              .filter((node) => node.type === "step" && node.selected)
              .map((node) => node.id);
            const [only] = ids;
            if (ids.length > 1) setSelection({ kind: "steps", ids });
            else setSelection(only === undefined ? null : { kind: "step", id: only });
          }}
          onSelectionContextMenu={(event) => {
            event.preventDefault();
            if (selection?.kind === "steps")
              setMenu({ x: event.clientX, y: event.clientY, kind: "steps", ids: selection.ids });
          }}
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
            if (selection?.kind === "steps" && selection.ids.includes(node.id)) {
              setMenu({ x: event.clientX, y: event.clientY, kind: "steps", ids: selection.ids });
              return;
            }
            setSelection({ kind: "step", id: node.id });
            setMenu({ x: event.clientX, y: event.clientY, kind: "step", id: node.id });
          }}
          onEdgeContextMenu={(event, edge) => {
            event.preventDefault();
            if (readOnly || edge.id === START_NODE) return;
            setSelection({ kind: "edge", key: edge.id });
            setMenu({ x: event.clientX, y: event.clientY, kind: "edge", key: edge.id });
          }}
          multiSelectionKeyCode={readOnly ? null : undefined}
          selectionKeyCode={readOnly ? null : undefined}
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
        {messages && <div className="workflow-messages">{messages}</div>}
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
                  deleteSteps([menu.id]);
                }}
              />
            ) : menu.kind === "steps" ? (
              <>
                {onExtractTemplate && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenu(null);
                      extract(menu.ids);
                    }}
                  >
                    {EXTRACT_LABEL}
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className={onExtractTemplate ? "separated" : undefined}
                  disabled={!menu.ids.every(removable)}
                  title={menu.ids.every(removable) ? undefined : CURRENT_STAYS}
                  onClick={() => {
                    setMenu(null);
                    deleteSteps(menu.ids);
                  }}
                >
                  Delete {menu.ids.length} steps
                </button>
              </>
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
            {...(onOpenTemplate === undefined ? {} : { onOpenTemplate })}
            {...(onWriteOutBlock === undefined || readOnly
              ? {}
              : { onWriteOut: () => onWriteOutBlock(selectedStep.id) })}
            labelOf={labelOf}
            onHalt={() => toggleHalt(selectedStep.id)}
            onChange={(next) => {
              if (onChange(next) === false) return;
              const renamed = next.steps.find((step) => !definition.steps.some((old) => old.id === step.id));
              if (renamed) setSelection({ kind: "step", id: renamed.id });
            }}
            onEnd={() => startConnection(selectedStep.id, undefined)}
            onDelete={() => deleteSteps([selectedStep.id])}
            onDeleteEdge={(key) => deleteEdge(key, true)}
            {...(removable(selectedStep.id) ? {} : { unremovable: CURRENT_STAYS })}
          />
        ) : selectedSteps.length > 0 ? (
          <StepsInspector
            steps={selectedSteps}
            onExtract={
              onExtractTemplate === undefined ? undefined : () => extract(selectedSteps.map((one) => one.id))
            }
            onDelete={() => deleteSteps(selectedSteps.map((one) => one.id))}
            unremovable={selectedSteps.every((one) => removable(one.id)) ? undefined : CURRENT_STAYS}
          />
        ) : selectedTool !== undefined ? (
          <ToolPreview tool={selectedTool} readOnly={readOnly} references={references} />
        ) : selectedWorkflow !== undefined ? (
          <TemplatePreview workflow={selectedWorkflow} />
        ) : selectedBlock !== undefined ? (
          <BlockInspector
            block={selectedBlock}
            definition={definition}
            readOnly={readOnly}
            onChange={onChange}
            {...(onOpenTemplate === undefined ? {} : { onOpenTemplate })}
          />
        ) : selectedEdge !== undefined ? (
          <ConnectionInspector
            edge={selectedEdge}
            definition={definition}
            choices={selectedEdgeChoices}
            fromBlock={selectedEdgeStep?.workflow !== undefined}
            readOnly={readOnly}
            labelOf={labelOf}
            onName={(name) => nameWayOut(selectedEdge, name)}
            onDelete={() => deleteEdge(edgeKey(selectedEdge))}
          />
        ) : (
          <WorkflowSettings definition={definition} readOnly={readOnly} onChange={onChange} />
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
