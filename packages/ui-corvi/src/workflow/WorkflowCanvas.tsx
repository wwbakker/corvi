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
  WorkflowDefinition,
  WorkflowStatus,
  WorkflowStep,
  WorkflowStepTemplateDto,
} from "@corvi/contracts/change-workflow";
import { STEP_ID, type WorkflowStepPhase } from "@corvi/change-workflow/model";
import { edgesFrom } from "@corvi/change-workflow/validate";
import { AgentIcon, HaltIcon, TrashIcon, UserIcon } from "../app-root/ui/icons.tsx";
import {
  END_NODE,
  addStep,
  connect,
  connectionNeeds,
  duplicateStep,
  edgeKey,
  endPosition,
  removeEdge,
  removeStep,
  renameOutcome,
  renameStepId,
  withStep,
} from "./graph.ts";

/** The drag payload a toolbox entry carries: the workflow step's key. */
const DRAG_TYPE = "application/x-corvi-workflow-step";

/** The empty step Corvi ships (copied into the global folder as `new`): first in the toolbox, as
 * the one to start from. */
const NEW_STEP = "new";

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
  readonly start: boolean;
  readonly current: boolean;
  readonly status: WorkflowStatus | undefined;
  readonly visits: number;
};
type StepNode = Node<StepData, "step">;
type EndNode = Node<Record<string, never>, "end">;
type CanvasNode = StepNode | EndNode;

function StepNodeView({ data, selected }: NodeProps<StepNode>): JSX.Element {
  const { step, reference, copy, start, current, status, visits } = data;
  const classes = [
    "workflow-node",
    step.kind,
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
        {step.kind === "user" ? <UserIcon title="user step" /> : <AgentIcon title="agent step" />}
        <span className="label">{step.label}</span>
      </div>
      <div className="meta">
        <span className="id">{step.id}</span>
        {start && <span className="tag">start</span>}
        {reference !== undefined && (
          <span className="tag" title={`the workflow step "${reference}": its file says what this step does`}>
            ↗ {reference}
          </span>
        )}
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
      <Handle type="source" position={Position.Bottom} id="out" />
    </div>
  );
}

function EndNodeView(): JSX.Element {
  return (
    <div className="workflow-end">
      <Handle type="target" position={Position.Top} id="in" />
      End
    </div>
  );
}

const NODE_TYPES = { step: StepNodeView, end: EndNodeView };

/** A text field that commits when it loses focus or on Enter, and follows its value when the graph
 * changes underneath. */
function CommitField({
  value,
  onCommit,
  multiline = false,
  disabled = false,
  placeholder,
  label,
}: {
  value: string;
  onCommit: (next: string) => void;
  multiline?: boolean;
  disabled?: boolean;
  placeholder?: string;
  label: string;
}): JSX.Element {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (): void => {
    if (draft !== value) onCommit(draft);
  };
  return multiline ? (
    <textarea
      aria-label={label}
      value={draft}
      disabled={disabled}
      placeholder={placeholder}
      rows={20}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
    />
  ) : (
    <input
      aria-label={label}
      value={draft}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(value);
      }}
    />
  );
}

/** What the inspector shows: a step or a connection of the graph, or a toolbox entry — the last
 * only to read: a workflow step is added by dragging it onto the canvas. */
type Selection =
  { kind: "step"; id: string } | { kind: "edge"; key: string } | { kind: "tool"; key: string } | null;
type Menu =
  { x: number; y: number; kind: "step"; id: string } | { x: number; y: number; kind: "edge"; key: string };
/** A connection waiting for the outcome names it needs. */
type PendingConnection = { from: string; to: string | undefined; existing: boolean };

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
  aside,
}: WorkflowCanvasProps): JSX.Element {
  const flow = useReactFlow<CanvasNode, Edge>();
  const [selection, setSelection] = useState<Selection>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [pending, setPending] = useState<PendingConnection | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const built = useMemo<CanvasNode[]>(() => {
    const steps: CanvasNode[] = definition.steps.map((step) => ({
      id: step.id,
      type: "step",
      position: step.position,
      selected: selection?.kind === "step" && selection.id === step.id,
      data: {
        step,
        reference: references ? step.step : undefined,
        copy: references && step.step === undefined,
        start: step.id === definition.start,
        current: step.id === current,
        status,
        visits: visits?.get(step.id) ?? 0,
      },
    }));
    const ends = definition.edges.some((edge) => edge.to === undefined);
    // The end node is always offered while editing, so a step can be connected to it; a read-only
    // graph shows it only when something ends there.
    return ends || !readOnly
      ? [
          ...steps,
          { id: END_NODE, type: "end", position: endPosition(definition), data: {}, draggable: false },
        ]
      : steps;
  }, [definition, current, status, visits, readOnly, selection, references]);
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>(built);
  useEffect(() => setNodes(built), [built, setNodes]);

  const edges = useMemo<Edge[]>(
    () =>
      definition.edges.map((edge) => {
        const key = edgeKey(edge);
        const from = definition.steps.find((step) => step.id === edge.from);
        const to = edge.to === undefined ? undefined : definition.steps.find((step) => step.id === edge.to);
        const back = from !== undefined && to !== undefined && to.position.y <= from.position.y;
        return {
          id: key,
          source: edge.from,
          target: edge.to ?? END_NODE,
          sourceHandle: back ? "back-out" : "out",
          targetHandle: back ? "back-in" : "in",
          ...(back ? { type: "smoothstep", pathOptions: { offset: 36, borderRadius: 10 } } : {}),
          ...(edge.outcome === undefined ? {} : { label: edge.outcome }),
          markerEnd: { type: MarkerType.ArrowClosed },
          selected: selection?.kind === "edge" && selection.key === key,
          className: edge.from === current ? "from-current" : undefined,
        };
      }),
    [definition.edges, definition.steps, selection, current],
  );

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
  const isReference = (step: WorkflowStep): boolean => references && step.step !== undefined;
  // The start can't be removed (the workflow would have nowhere to begin), nor the step a
  // change's workflow is at (the pointer would point at nothing).
  const removable = (id: string): boolean => id !== definition.start && id !== current;

  const unremovable = (id: string): string =>
    id === current ? "the workflow is at this step: jump elsewhere first" : "the start can't be removed";

  /** Every way of deleting asks first: a step carries instructions someone wrote. */
  const deleteStep = (id: string): void => {
    if (!removable(id)) {
      setRefusal(`"${labelOf(id)}": ${unremovable(id)}`);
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
  const startConnection = (from: string, to: string | undefined): void => {
    // Two edges between the same steps would be two names for one way: refused before asking for
    // a name.
    if (edgesFrom(definition, from).some((edge) => edge.to === to)) {
      setRefusal(`"${labelOf(from)}" already leads to ${to === undefined ? "the end" : `"${labelOf(to)}"`}`);
      return;
    }
    setRefusal(null);
    const needs = connectionNeeds(definition, from);
    if (!needs.outcome) onChange(connect(definition, from, to));
    else setPending({ from, to, existing: needs.existing !== undefined });
  };

  const onConnect = (connection: Connection): void => {
    if (readOnly || connection.source === END_NODE) return;
    startConnection(connection.source, connection.target === END_NODE ? undefined : connection.target);
  };

  const add = (template: WorkflowStepTemplateDto, position: { x: number; y: number }): void => {
    // A template points to the step file; a change's workflow copies it and remembers where from.
    // A step file whose name is not a step id cannot be pointed to: that drop is a plain copy.
    const added = addStep(
      definition,
      STEP_ID.test(template.id) ? { ...template, step: template.id } : template,
      position,
    );
    onChange(added.definition);
    setSelection({ kind: "step", id: added.id });
  };

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const key = event.dataTransfer.getData(DRAG_TYPE);
    const template = library.find((one) => one.key === key);
    if (template === undefined || readOnly) return;
    add(template, flow.screenToFlowPosition({ x: event.clientX - 80, y: event.clientY - 20 }));
  };

  const selectedStep = selection?.kind === "step" ? stepById(selection.id) : undefined;
  const selectedTool =
    selection?.kind === "tool" ? library.find((one) => one.key === selection.key) : undefined;
  const tools = [...library].sort((a, b) => Number(b.id === NEW_STEP) - Number(a.id === NEW_STEP));
  const selectedEdge =
    selection?.kind === "edge" ? definition.edges.find((edge) => edgeKey(edge) === selection.key) : undefined;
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
          nodes={nodes}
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
            setSelection(node.type === "step" ? { kind: "step", id: node.id } : null)
          }
          onEdgeClick={(_event, edge) => setSelection({ kind: "edge", key: edge.id })}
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
            if (readOnly) return;
            setSelection({ kind: "edge", key: edge.id });
            setMenu({ x: event.clientX, y: event.clientY, kind: "edge", key: edge.id });
          }}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          deleteKeyCode={null}
          fitView
          fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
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
                isCurrent={menu.id === current}
                removable={removable(menu.id)}
                onClose={() => setMenu(null)}
                onHalt={() => toggleHalt(menu.id)}
                onJump={onJump && menu.id !== current ? () => onJump(menu.id) : undefined}
                onStart={() => onChange({ ...definition, start: menu.id })}
                onDuplicate={() => onChange(duplicateStep(definition, menu.id))}
                onSave={
                  onSaveStep && unresolvedReferences?.has(menu.id) !== true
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
            copy={references && selectedStep.step === undefined}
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
            {...(removable(selectedStep.id) ? {} : { unremovable: unremovable(selectedStep.id) })}
          />
        ) : selectedTool !== undefined ? (
          <ToolPreview tool={selectedTool} readOnly={readOnly} references={references} />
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
              <CommitField
                label="outcome"
                value={selectedEdge.outcome ?? ""}
                disabled={readOnly}
                placeholder="needed when the step has several ways out"
                onCommit={(name) => {
                  const next = renameOutcome(definition, edgeKey(selectedEdge), name);
                  if (onChange(next) === false) return;
                  const moved = next.edges.find(
                    (edge) =>
                      edge.from === selectedEdge.from &&
                      edge.to === selectedEdge.to &&
                      (edge.outcome ?? "") === name.trim(),
                  );
                  if (moved) setSelection({ kind: "edge", key: edgeKey(moved) });
                }}
              />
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
            <p className="hint">
              Select a step or a connection to edit it, and press Delete to remove it. Drag from a step's
              bottom handle to another step, or to End, to connect them; right-click a step for more.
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
            onChange(connect(definition, pending.from, pending.to, outcome, existing));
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
  isCurrent,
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
  isCurrent: boolean;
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
        !(reference && step.step !== undefined) &&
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
          ...(removable
            ? {}
            : {
                title: isCurrent
                  ? "the workflow is at this step: jump elsewhere first"
                  : "the start can't be removed",
              }),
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
      {copy && (
        <p className="hint workflow-copy">
          A copy kept in this template.
          {canSave &&
            " Save to catalogue… (right-click the step) makes it a workflow step this template points to."}
        </p>
      )}
      <label>
        Name
        <CommitField
          label="step name"
          value={step.label}
          disabled={fixed}
          onCommit={(label) => edit((one) => ({ ...one, label }))}
        />
      </label>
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
      <label>
        Who finishes it
        <select
          value={step.kind}
          disabled={fixed}
          onChange={(e) => edit((one) => ({ ...one, kind: e.target.value === "user" ? "user" : "agent" }))}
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
      <h5>Ways out</h5>
      {ways.length === 0 && <p className="hint">None: finishing this step finishes the workflow.</p>}
      <ul className="workflow-ways">
        {ways.map((edge) => (
          <li key={edgeKey(edge)}>
            <span>
              {edge.outcome ? <code>{edge.outcome}</code> : "done"} → {labelOf(edge.to)}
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
      </ul>
      {!readOnly && !ways.some((edge) => edge.to === undefined) && (
        <button type="button" onClick={onEnd}>
          Add a way out that ends the workflow
        </button>
      )}
    </section>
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

/** A second way out of a step needs names for the ways out: the agent picks one when it is done. */
function OutcomeDialog({
  pending,
  taken,
  labelOf,
  onCancel,
  onConfirm,
}: {
  pending: PendingConnection;
  /** The outcome names the step's ways out already have. */
  taken: readonly string[];
  labelOf: (id: string | undefined) => string;
  onCancel: () => void;
  onConfirm: (outcome: string, existing: string | undefined) => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const [outcome, setOutcome] = useState("");
  const [existing, setExisting] = useState("");
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  const name = outcome.trim();
  const other = existing.trim();
  const problem =
    name !== "" && taken.includes(name)
      ? `"${name}" is already a way out of this step`
      : pending.existing && name !== "" && name === other
        ? "the two ways out need different names"
        : null;
  const ready = name !== "" && (!pending.existing || other !== "") && problem === null;
  return (
    <dialog ref={ref} onCancel={onCancel} onClose={onCancel}>
      <h3>
        {labelOf(pending.from)} → {labelOf(pending.to)}
      </h3>
      <p className="hint">
        "{labelOf(pending.from)}" now has more than one way out, so each needs a name: whoever finishes the
        step picks one.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) onConfirm(outcome, pending.existing ? existing : undefined);
        }}
      >
        <label>
          This way out
          <input
            autoFocus
            value={outcome}
            placeholder="e.g. approved"
            onChange={(e) => setOutcome(e.target.value)}
          />
        </label>
        {problem && <p className="error">{problem}</p>}
        {pending.existing && (
          <label>
            The way out it already has
            <input
              value={existing}
              placeholder="e.g. changes-requested"
              onChange={(e) => setExisting(e.target.value)}
            />
          </label>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!ready}>
            Connect
          </button>
        </div>
      </form>
    </dialog>
  );
}
