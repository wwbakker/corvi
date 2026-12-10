/**
 * The MCP tools, generated from the operation table: one tool per group (`change`, `workflow`,
 * `subagent`, `action`, `terminal`, …), each a flat object with an `operation` enum and every parameter of the
 * group's operations as an optional property. (A union per tool would state each operation's
 * own required fields, but Claude only accepts a tool input schema that is a plain object at the
 * top level.) The chosen operation's own schema and rules are applied when the tool runs, so a
 * missing or misplaced field is an error result naming it.
 *
 * Plain functions over the table and a client: the Effect server (`./server.ts`) only registers
 * them, so what a tool says and does is testable without a transport.
 */
import { ClientError, makeCorviClient } from "@corvi/client";
import type { WorkflowSubagents } from "@corvi/contracts/change-workflow";
import { SUBAGENT_AWAIT_MAX_WAIT_SECONDS } from "@corvi/contracts/subagents";

import { resolveRole, type Role } from "../change-context.ts";
import { clientProbe, resolveServer, serverCandidates } from "../discovery.ts";
import { CliFailure } from "../errors.ts";
import {
  OPERATIONS,
  inboxNoticeFor,
  parameterSpecs,
  perform,
  prepare,
  type AnyOperation,
  type ParameterSpec,
  type Surface,
  type ToolGroup,
} from "../operations/index.ts";

/** The tools a change agent's pane is offered (and a pane outside any change: the same tools,
 * each naming its change). */
export const CHANGE_TOOL_GROUPS: readonly ToolGroup[] = [
  "change",
  "workflow",
  "subagent",
  "action",
  "terminal",
  "browser",
  "setup",
  "feedback",
];

/** The tools the orchestrator's pane is offered: its own, the workspace's feedback, and a look at
 * the changes. */
export const ORCHESTRATOR_TOOL_GROUPS: readonly ToolGroup[] = ["orchestrator", "feedback", "change"];

/** The operations the orchestrator's pane is offered, by name. It starts changes and watches
 * them; it does not work inside one, so a change's workflow, subagents, actions, repositories
 * and lifecycle are not its to drive, and an entry becomes a change only through `start` (which
 * also holds the cap), never through `convert`. */
const ORCHESTRATOR_OPERATION_NAMES: ReadonlySet<string> = new Set([
  "orchestrator.queue",
  "orchestrator.status",
  "orchestrator.start",
  "orchestrator.await",
  "feedback.create",
  "feedback.list",
  "feedback.get",
  "feedback.update",
  "feedback.comment",
  "feedback.set-status",
  "feedback.merge",
  "change.list",
  "change.show",
]);

/** What a pane was set up with, beyond whose it is. */
export type PaneSetup = {
  /** Its questions go through Corvi (`questions: corvi` in its change's workflow, read when the
   * pane was launched): it is offered the `inbox` tool. Otherwise it asks the way its harness does. */
  readonly questionsThroughCorvi?: boolean;
  /** Where its agent delegates (`subagents` in its change's workflow, read when the pane was
   * launched). `harness` and `none` leave out the `subagent` tool; absent and `corvi` offer it. */
  readonly subagents?: WorkflowSubagents;
};

/** Whether a pane is offered the `subagent` tool. Only a change's own pane can be told not to. */
const offersSubagents = (role: Role, setup: PaneSetup): boolean =>
  role.role !== "change" || (setup.subagents !== "harness" && setup.subagents !== "none");

/** The tool groups a pane of this role is offered. */
export const toolGroupsFor = (role: Role, setup: PaneSetup = {}): readonly ToolGroup[] => {
  if (role.role === "orchestrator") return ORCHESTRATOR_TOOL_GROUPS;
  const inbox = role.role === "change" && setup.questionsThroughCorvi === true;
  return [
    ...CHANGE_TOOL_GROUPS.filter((group) => group !== "subagent" || offersSubagents(role, setup)),
    ...(inbox ? (["inbox"] as const) : []),
  ];
};

/** Whether a pane of this role is offered the operation as a tool. The CLI offers everything. */
const offered = (role: Role, op: AnyOperation): boolean =>
  role.role !== "orchestrator" || ORCHESTRATOR_OPERATION_NAMES.has(op.name);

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

/** What a tool call answers: the human summary, and whether it failed. Only the text: a harness
 * that is sent structured content shows the model that instead (Claude Code does), and the
 * operation's value is written for programs, not for a model — they read it with `corvi --json`. */
export type ToolResult = {
  readonly isError: boolean;
  readonly text: string;
};

/** The guidance each tool carries. Every harness shows a tool's description to the model (pi
 * does not show server instructions for tools it declares directly), so the workflow lives here. */
const GROUP_GUIDANCE: Readonly<Record<ToolGroup, (role: Role) => string>> = {
  change: (role) => {
    switch (role.role) {
      case "orchestrator":
        return "The Corvi changes on this server: list them, or show one by its id as change.";
      case "change":
        return [
          `The Corvi change this pane works on (${role.changeId}): its record, phase and repositories.`,
          "Operations act on this change unless given another's id as change.",
        ].join(" ");
      case "none":
        return [
          "The Corvi change this pane works on: its record, phase and repositories.",
          "Operations act on this change unless given another's id as change.",
        ].join(" ");
    }
  },
  orchestrator: () =>
    [
      "You are this workspace's feedback orchestrator. Feedback entries the user marked for automated",
      "pickup wait in a queue; each becomes a change that follows its workflow, worked by an agent of its",
      "own. Only a few may be working at once (the cap), and the server refuses a start beyond it.",
      "The loop: status (the cap, the free slots, the changes you started) and queue (what waits, with",
      "repositories and details); merge first, then start: when queued entries report the same thing or",
      "closely related ones that belong in one change, merge them into one (the feedback tool's merge,",
      "into the oldest queued one), and look with the feedback tool's list and its search for open",
      "entries that duplicate a queued one, to merge into it too. The entry merged into stays queued",
      "and is the one you start; the others are done. Then, while a slot is free and something is",
      "queued, choose an entry and start it; await with the revision status gave you, and look again",
      "when it answers.",
      "You choose which entry and when. Prefer the oldest unless there is a reason not to. Do not",
      "run two entries together that would edit the same code: they would conflict when merged, so let",
      "the first finish (its change leaves status) before starting the second. A large refactor",
      "runs alone: start nothing else until it is done. A change that is waiting holds no slot: it wants",
      "its user, or its work is finished and awaits a merge (small work often is, within a minute of",
      "its start); that is theirs to act on, not yours, and you need not check which. A change",
      "whose agent just stopped stays working (cooling down) for a while, so a quick answer from its user",
      "finds its slot still there. When the user caps the open changes too, waiting ones count against",
      "that cap until they are completed or cancelled; freeSlots already accounts for both caps.",
      "A start that answers started false made the change but not its agent: note it and go on.",
      "await answers timeout after five minutes: check status and await again. When you hold an entry",
      "back, say why in a comment on it (the feedback tool's comment), so the user sees it. When the",
      "queue is empty and nothing you started is working, say what was started and stop. When",
      "nothing is working and every entry still queued is held back for a change that waits on its",
      "user, stop too, saying which entries wait for which change: an await would only time out.",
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
      "screen shows a subagent's pane as text: read it when one seems stuck, asks something or has ended.",
      "Your client may move a long await to the background and hand you its answer later as a notification:",
      "that await is still running, so do not call await again for the same turn while you wait for it.",
    ].join(" "),
  workflow: () =>
    [
      "This change's own workflow: the steps it works through, where it stands, and editing this change's copy.",
      "If this change has a workflow, call show once to learn it (its instructions apply to every step),",
      "then step to read the step you are at, and follow that step's instructions. Finish a step with done",
      "(naming the outcome when it has several ways out, with an optional note for the next step); done and",
      "proceed answer with the step they lead to, so there is no need to call step after them. When told",
      "a step is halted, stop and wait for the user; when they say continue, call proceed. A user step is the",
      "user's to finish: stop and wait. A workflow that is off is the user working without it: do not",
      "follow it unless they ask. Reusable workflow templates and workflow steps are under setup,",
      "not here.",
    ].join(" "),
  action: () => "The actions this change may run: list them, then run one by its key.",
  terminal: () =>
    [
      "This change's terminal windows, to read: list them, then screen with a window's id for what it shows",
      "as text, with lines for the scrollback above it. Use it to see how a command or an action's window",
      "is doing. It only looks: nothing is typed, and the user's view does not change. Without a window it",
      "reads the active one, which may be your own. A subagent's pane is easier by its id: the subagent",
      "tool's screen.",
    ].join(" "),
  browser: () =>
    [
      "Web pages shown to the user as tabs of this change, beside its terminal windows. Open one to put",
      "a page in front of the user (the dev server you started, a pull request); it lands at the end of",
      "the change's tab row without taking their screen. You cannot read or drive the page: say in your",
      "reply what to look at. list gives each tab's id; close one you opened when it is no longer useful.",
    ].join(" "),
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
  inbox: () =>
    [
      "Your questions for the user, and their answers. In this pane, ask the user through this tool and",
      "never in the terminal: nobody is watching it. ask posts your questions, each with a few options",
      "and the one you recommend, and returns at once; continue on your recommendations without waiting.",
      "The user confirms or changes the answers in Corvi when they get to it. A confirmed recommendation",
      "tells you nothing new and is never announced. An answer that differs is announced at the end of a",
      "later Corvi tool result (or typed to you when you have stopped): read it with read, then redo the",
      "work it changes. read also says how many questions are still open and how many were confirmed, so",
      "nothing unread does not mean nobody answered.",
      "Ask only what you cannot decide from the code and the plan, and only what changes what you build.",
    ].join(" "),
  feedback: (role) =>
    role.role === "orchestrator"
      ? [
          "Issues, improvements and ideas for this workspace. Use it to read an entry in full before",
          "starting it, to search for entries that report the same thing and merge them into one before",
          "starting it, to comment on an entry (why you held it back), to set one aside (set-status, with a note saying why), or to log what",
          "did not work. An entry becomes a change only through the orchestrator tool's start.",
        ].join(" ")
      : [
          "Issues, improvements and ideas for this workspace (about a repository, a tool, the process,",
          "a harness or Corvi itself). Use when the user asks to log, inspect, edit, comment on, merge,",
          "triage or convert feedback. Context (workspace, machine, change, repositories, harness, agent, session) is",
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
  longAwaitAdvice: "",
};

/** How the `change` property reads for a pane of this role. */
const changePropertyDescription = (role: Role): string => {
  switch (role.role) {
    case "change":
      return `the change to act on, by id (default: this pane's change, ${role.changeId})`;
    case "orchestrator":
      return "the change to act on, by id";
    case "none":
      return "the change to act on, by id (default: the change of the working directory)";
  }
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

/** The tools a pane of this role is offered: a change agent's name its change (in the `change`
 * tool), the orchestrator's are its own smaller set. */
export const toolDefinitions = (role: Role, setup: PaneSetup = {}): readonly ToolDefinition[] =>
  toolGroupsFor(role, setup).map((group) => {
    const ops = OPERATIONS.filter(
      (op) => op.audience !== "integration" && op.audience.agent === group && offered(role, op),
    );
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
    // The orchestrator's feedback is its workspace's, whatever change an entry came from: its
    // feedback tool takes no change.
    const takesChange =
      ops.some((op) => op.scope === "change") && !(role.role === "orchestrator" && group === "feedback");
    const changeProperty: Readonly<Record<string, Readonly<Record<string, unknown>>>> = takesChange
      ? { [CHANGE_PROPERTY]: { type: "string", description: changePropertyDescription(role) } }
      : {};
    return {
      name: group,
      description: [
        GROUP_GUIDANCE[group](role),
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
    const role = await resolveRole({
      ...(changeGiven ? { flag: change as string } : {}),
      env: context.env,
      cwd: context.cwd,
    });
    const candidates = await serverCandidates({ envUrl: context.env.CORVI_URL, env: context.env });
    const server = await resolveServer({
      candidates,
      changeId: op.scope === "change" && role.role === "change" ? role.changeId : undefined,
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
        role,
        env: context.env,
        cwd: context.cwd,
        surface: MCP_SURFACE,
        ...(signal === undefined ? {} : { signal }),
      },
      params,
    );
    const text = outcome.human === "" ? "(none)" : outcome.human;
    const notice = await inboxNoticeFor(op, { client, role, env: context.env, surface: MCP_SURFACE });
    return {
      isError: false,
      text: notice === undefined ? text : `${text}\n\n${notice}`,
    };
  } catch (error) {
    if (error instanceof CliFailure) return failure(error.message);
    if (error instanceof ClientError) return failure(`${command} was refused: ${error.message}`);
    return failure(`${command} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** The server's instructions: the shortened guidance, for the harnesses that show them. A
 * harness shows them at session start, before it loads any tool, so a rule every turn needs (where
 * questions go) belongs here as well as in its tool's description. */
export const serverInstructions = (role: Role, setup: PaneSetup = {}): string => {
  if (role.role === "orchestrator") {
    return [
      `This pane is the feedback orchestrator of the Corvi workspace ${role.workspace}; it belongs to no change.`,
      "Use the orchestrator tool to read the queue and the status, start entries while slots are free, and await the next change: its description carries the steps.",
    ].join(" ");
  }
  const subagents = offersSubagents(role, setup);
  return [
    role.role === "change"
      ? `This pane belongs to Corvi change ${role.changeId}. These tools are its control plane: the change's record, ${subagents ? "subagents, " : ""}actions and configuration.`
      : "Corvi's control plane for a change: its record, subagents, actions and configuration.",
    ...(subagents
      ? [
          "To delegate work, use the subagent tool: create or send, then await the turn you sent, then read its result.",
        ]
      : []),
    ...(role.role === "change" && setup.questionsThroughCorvi === true
      ? [
          "Ask the user through the inbox tool (`inbox ask`, or `corvi inbox ask` in a shell), never in the terminal: nobody is watching it.",
          "Give each question your recommendation and continue on it.",
        ]
      : []),
  ].join(" ");
};
