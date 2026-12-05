/**
 * The MCP tools, generated from the operation table: one tool per group (`change`, `workflow`,
 * `subagent`, `action`, `setup`), each a flat object with an `operation` enum and every parameter of the
 * group's operations as an optional property. (A union per tool would state each operation's
 * own required fields, but Claude only accepts a tool input schema that is a plain object at the
 * top level.) The chosen operation's own schema and rules are applied when the tool runs, so a
 * missing or misplaced field is an error result naming it.
 *
 * Plain functions over the table and a client: the Effect server (`./server.ts`) only registers
 * them, so what a tool says and does is testable without a transport.
 */
import { ClientError, makeCorviClient } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import { SUBAGENT_AWAIT_MAX_WAIT_SECONDS } from "@corvi/contracts/subagents";

import { resolveChangeId } from "../change-context.ts";
import { clientProbe, resolveServer, serverCandidates } from "../discovery.ts";
import { CliFailure } from "../errors.ts";
import {
  OPERATIONS,
  parameterSpecs,
  perform,
  prepare,
  type AnyOperation,
  type ParameterSpec,
  type Surface,
  type ToolGroup,
} from "../operations/index.ts";

export const TOOL_GROUPS: readonly ToolGroup[] = [
  "change",
  "workflow",
  "subagent",
  "action",
  "setup",
  "feedback",
];

export type ToolDefinition = {
  readonly name: ToolGroup;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    readonly required: readonly string[];
  };
  /** The group's operations by the name the `operation` field takes. */
  readonly operations: ReadonlyMap<string, AnyOperation>;
};

/** What a tool call answers: the human summary for the model, the operation's value for a
 * program, and whether it failed. */
export type ToolResult = {
  readonly isError: boolean;
  readonly text: string;
  readonly structured?: { readonly value: unknown };
};

/** The guidance each tool carries. Every harness shows a tool's description to the model (pi
 * does not show server instructions for tools it declares directly), so the workflow lives here. */
const GROUP_GUIDANCE: Readonly<Record<ToolGroup, (changeId: string | undefined) => string>> = {
  change: (changeId) =>
    [
      changeId === undefined
        ? "The Corvi change this pane works on: its record, phase and repositories."
        : `The Corvi change this pane works on (${changeId}): its record, phase and repositories.`,
      "Operations act on this change unless given another's id as change.",
    ].join(" "),
  subagent: () =>
    [
      "Persistent subagents for this change: delegate work and collect the replies.",
      "To delegate: setup subagent.profile.list for the profile keys; create (answers the first message number);",
      "send (answers the message number n, the turn to await); await with ids [id] and turn n, until that turn",
      "is settled; result with id and turn n for the reply. Await the turn you sent rather than polling",
      "show or result. await waits up to waitSeconds (30 minutes when not given; 0 reports how they stand now),",
      "then answers timeout with how each subagent stands: one still working (a long review) is normal, so await",
      "again, or pass a shorter waitSeconds to check in sooner. It is no reason to spawn another.",
    ].join(" "),
  workflow: () =>
    [
      "This change's own workflow: the steps it works through, where it stands, and editing this change's copy.",
      "If this change has a workflow, call show once to learn it (its instructions apply to every step),",
      "then step each time you arrive at a step, and follow that step's instructions. Finish a step with done",
      "(naming the outcome when it has several ways out, with an optional note for the next step). When told",
      "a step is halted, stop and wait for the user; when they say continue, call proceed. A user step is the",
      "user's to finish: stop and wait. A workflow that is off is the user working without it: do not",
      "follow it unless they ask. Reusable workflow templates and workflow steps are under setup,",
      "not here.",
    ].join(" "),
  action: () => "The actions this change may run: list them, then run one by its key.",
  setup: () =>
    [
      "Occasional configuration: the action, subagent and harness profile files (list, write, delete),",
      "the harness programs and profiles, and the configured workspaces. A profile file is Markdown with",
      "frontmatter; write takes its whole text as content. Also the reusable workflow templates (YAML)",
      "and workflow steps (Markdown) every change's workflow is copied from. A template's step usually",
      "points to a workflow step (`{ id: review, step: agent-review, position: … }`) and then takes",
      "its label, kind, halt, phase and instructions from that file; a step without `step` is written",
      "out in full. A change's own workflow is under the workflow tool, not here.",
    ].join(" "),
  feedback: () =>
    [
      "Issues, improvements and ideas for this workspace (about a repository, a tool, the process,",
      "a harness or Corvi itself). Use when the user asks to log, inspect, edit, triage or convert",
      "feedback. Context (workspace, machine, change, repositories, harness, agent, session) is",
      "filled in automatically by the server; only description is required for create.",
    ].join(" "),
};

/** The name the `operation` field takes: the operation's name without its tool's prefix
 * (`repository.add` in `change`), or whole where the group is not its prefix (`setup`). */
const operationKey = (group: ToolGroup, op: AnyOperation): string =>
  op.name.startsWith(`${group}.`) ? op.name.slice(group.length + 1) : op.name;

/** The tool an operation is offered in; none for the integrations' own operations. */
const toolOf = (op: AnyOperation): ToolGroup | undefined =>
  op.audience === "integration" ? undefined : op.audience.agent;

/** The MCP tools as a surface: an operation is its tool and the `operation` value, a parameter
 * its property, and a next step a tool call with its arguments. */
export const MCP_SURFACE: Surface = {
  command: (op) => {
    const tool = toolOf(op);
    return tool === undefined ? op.name : `${tool} ${operationKey(tool, op)}`;
  },
  names: () => (key) => key,
  change: "change (the change's id)",
  enabled: (key) => `${key}: true`,
  invocation: (op, params) => {
    const tool = toolOf(op);
    return tool === undefined
      ? `corvi ${op.cliPath.join(" ")}`
      : `${tool} ${JSON.stringify({ operation: operationKey(tool, op), ...params })}`;
  },
  awaitWaitSeconds: SUBAGENT_AWAIT_MAX_WAIT_SECONDS,
};

/** The property every tool with a change-scoped operation takes: the change to act on. */
const CHANGE_PROPERTY = "change";

/** One property of a group's schema: the parameter's own schema, described with every
 * operation that takes it. */
const mergeProperty = (
  group: ToolGroup,
  uses: readonly { readonly op: AnyOperation; readonly spec: ParameterSpec }[],
): Readonly<Record<string, unknown>> => {
  const first = uses[0]!;
  for (const use of uses) {
    if (use.spec.type !== first.spec.type) {
      throw new Error(
        `tool ${group}: ${first.spec.key} is ${first.spec.type} in ${first.op.name} but ${use.spec.type} in ${use.op.name}`,
      );
    }
  }
  const descriptions = new Set(uses.map((use) => use.spec.description));
  const names = uses.map((use) => operationKey(group, use.op)).join(", ");
  const description =
    descriptions.size === 1
      ? `${first.spec.description} (${names})`
      : uses.map((use) => `${operationKey(group, use.op)}: ${use.spec.description}`).join("; ");
  // A constraint the operations do not all share (a closed set of values in one, a minimum
  // length in another) is left out: the chosen operation's own schema applies it on the call.
  const shared = Object.entries(first.spec.jsonSchema).filter(
    ([keyword, value]) =>
      keyword !== "description" &&
      uses.every((use) => JSON.stringify(use.spec.jsonSchema[keyword]) === JSON.stringify(value)),
  );
  return { ...Object.fromEntries(shared), description };
};

/** One operation's line in its tool's description: its name, the parameters it requires, and
 * its summary. */
const operationLine = (group: ToolGroup, op: AnyOperation): string => {
  const required = parameterSpecs(op)
    .filter((spec) => spec.required)
    .map((spec) => spec.key);
  return `- ${operationKey(group, op)}${required.length === 0 ? "" : ` (${required.join(", ")})`}: ${op.summary}`;
};

/** The five tools, for the change the pane belongs to (named in the `change` tool). */
export const toolDefinitions = (changeId: string | undefined): readonly ToolDefinition[] =>
  TOOL_GROUPS.map((group) => {
    const ops = OPERATIONS.filter((op) => op.audience !== "integration" && op.audience.agent === group);
    const byKey = new Map<string, { op: AnyOperation; spec: ParameterSpec }[]>();
    for (const op of ops) {
      for (const spec of parameterSpecs(op)) {
        const uses = byKey.get(spec.key) ?? [];
        uses.push({ op, spec });
        byKey.set(spec.key, uses);
      }
    }
    const operations = new Map(ops.map((op) => [operationKey(group, op), op]));
    if (byKey.has(CHANGE_PROPERTY)) throw new Error(`tool ${group}: a parameter is named ${CHANGE_PROPERTY}`);
    const changeProperty: Readonly<Record<string, Readonly<Record<string, unknown>>>> = ops.some(
      (op) => op.scope === "change",
    )
      ? {
          [CHANGE_PROPERTY]: {
            type: "string",
            description:
              changeId === undefined
                ? "the change to act on, by id (default: the change of the working directory)"
                : `the change to act on, by id (default: this pane's change, ${changeId})`,
          },
        }
      : {};
    return {
      name: group,
      description: [
        GROUP_GUIDANCE[group](changeId),
        "",
        "Operations (required fields in parentheses):",
        ...ops.map((op) => operationLine(group, op)),
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            enum: [...operations.keys()],
            description: "which operation to run; the description lists each one",
          },
          ...Object.fromEntries([...byKey].map(([key, uses]) => [key, mergeProperty(group, uses)])),
          ...changeProperty,
        },
        required: ["operation"],
      },
      operations,
    };
  });

/** Where a tool call runs: the pane's environment and working directory, and a signal the
 * harness's cancellation aborts. */
export type CallContext = {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly signal?: AbortSignal;
};

const failure = (text: string): ToolResult => ({ isError: true, text });

/** Run one tool call. Never throws: a mistake, a refusal or a missing server is an error result
 * whose text says what happened, the way the CLI would say it. */
export const callTool = async (
  definition: ToolDefinition,
  payload: unknown,
  context: CallContext,
): Promise<ToolResult> => {
  const fields = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  const { operation: name, [CHANGE_PROPERTY]: change, ...raw } = fields;
  const op = typeof name === "string" ? definition.operations.get(name) : undefined;
  if (op === undefined) {
    return failure(
      `${definition.name} needs operation: one of ${[...definition.operations.keys()].join(", ")}`,
    );
  }
  const command = MCP_SURFACE.command(op);
  const given = Object.fromEntries(
    // An absent optional field may arrive as null from a client that fills every property.
    Object.entries(raw).filter(([, value]) => value !== null && value !== undefined),
  );
  const taken = new Set(parameterSpecs(op).map((spec) => spec.key));
  const changeGiven = change !== null && change !== undefined;
  if (changeGiven && (op.scope !== "change" || typeof change !== "string" || change === "")) {
    return failure(
      op.scope !== "change"
        ? `${command} does not take ${CHANGE_PROPERTY}: it acts on no one change`
        : `${command} needs ${MCP_SURFACE.change}`,
    );
  }
  const foreign = Object.keys(given).filter((key) => !taken.has(key));
  if (foreign.length > 0) {
    return failure(
      `${command} does not take ${foreign.join(", ")}${taken.size === 0 ? "" : ` (it takes ${[...taken].join(", ")})`}`,
    );
  }
  try {
    const params = prepare(op, given, MCP_SURFACE);
    const changeId = await resolveChangeId({
      flag: changeGiven ? (change as string) : undefined,
      env: context.env.CORVI_CHANGE_ID,
      cwd: context.cwd,
    });
    const candidates = await serverCandidates({ envUrl: context.env.CORVI_URL, env: context.env });
    const server = await resolveServer({
      candidates,
      changeId: op.scope === "change" ? changeId : undefined,
      probe: clientProbe(),
    });
    const signal = context.signal;
    const client = makeCorviClient({
      baseUrl: server.url,
      ...(signal === undefined
        ? {}
        : {
            // Cancelled by the harness, or by the client's own signal: whichever comes first.
            fetch: (input, init) =>
              fetch(input, {
                ...init,
                signal: init?.signal == null ? signal : AbortSignal.any([init.signal, signal]),
              }),
          }),
    });
    const outcome = await perform(
      op,
      {
        client,
        changeId: changeId === undefined ? undefined : ChangeId.make(changeId),
        env: context.env,
        cwd: context.cwd,
        surface: MCP_SURFACE,
        ...(signal === undefined ? {} : { signal }),
      },
      params,
    );
    return {
      isError: false,
      text: outcome.human === "" ? "(none)" : outcome.human,
      structured: { value: outcome.value },
    };
  } catch (error) {
    if (error instanceof CliFailure) return failure(error.message);
    if (error instanceof ClientError) return failure(`${command} was refused: ${error.message}`);
    return failure(`${command} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** The server's instructions: the shortened guidance, for the harnesses that show them. */
export const serverInstructions = (changeId: string | undefined): string =>
  [
    changeId === undefined
      ? "Corvi's control plane for a change: its record, subagents, actions and configuration."
      : `This pane belongs to Corvi change ${changeId}. These tools are its control plane: the change's record, subagents, actions and configuration.`,
    "To delegate work, use the subagent tool: create or send, then await the turn you sent, then read its result.",
  ].join(" ");
