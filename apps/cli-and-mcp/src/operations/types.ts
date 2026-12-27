/**
 * What one Corvi operation is, independent of the surface that calls it.
 *
 * Each operation is defined once — its parameters, what it does with the client, its human
 * summary and its exit code — and the CLI and the MCP server are both built from the table
 * (`./index.ts`). A surface only turns its own input into the operation's parameters and its
 * outcome into its own output: argv and stdout for the CLI, a tool call and its result for MCP.
 */
import type { Schema } from "effect";

import type { CorviClient } from "@corvi/client";

import type { Role } from "../change-context.ts";

/** The MCP tool an agent-facing operation is grouped under. Most operations are rare, so the
 * model sees a few grouped tools and picks the operation inside one; `setup` gathers the
 * occasional configuration (profile files, harness and workspace listings). */
export type ToolGroup =
  | "change"
  | "workflow"
  | "subagent"
  | "script"
  | "prompt"
  | "terminal"
  | "browser"
  | "setup"
  | "feedback"
  | "inbox"
  | "orchestrator"
  | "project";

/** The tool groups the orchestrator's pane has: its own, the workspace's feedback, and a look at
 * the changes. */
export const ORCHESTRATOR_TOOL_GROUPS = [
  "orchestrator",
  "feedback",
  "change",
] as const satisfies readonly ToolGroup[];

/** The tool groups the pane of a project's agent has: the workspace's projects and feedback, and the
 * changes to look at and to make. */
export const PROJECT_TOOL_GROUPS = ["project", "feedback", "change"] as const satisfies readonly ToolGroup[];

/** The groups a pane without a change shares with a change's own. */
type SharedToolGroup = "feedback" | "change";

/** Who calls an operation. `integration` operations (agent status, the subagent relay) are the
 * harness integrations' own protocol: on the CLI, never offered to a model as a tool.
 *
 * In a group that panes without a change have too, every operation says whether each of them is offered
 * it. The orchestrator (`orchestrator`) starts changes and watches them; it does not work inside one, so a
 * change's workflow, subagents, scripts, prompts, repositories and lifecycle are not its to drive, and an
 * entry becomes a change only through `orchestrator.start` (which also holds the cap), never through
 * `feedback.convert`. A project's agent (`project`) works in its own folder: it makes changes for what
 * belongs in one, and does not work inside those either. */
export type Audience =
  | { readonly agent: SharedToolGroup; readonly orchestrator: boolean; readonly project: boolean }
  | { readonly agent: "orchestrator"; readonly orchestrator: boolean }
  | { readonly agent: Exclude<ToolGroup, SharedToolGroup | "orchestrator"> }
  | "integration";

/** What an operation runs with. The surface resolves the server and the change before it runs
 * one, so an operation never discovers anything itself. */
export type OperationContext = {
  readonly client: CorviClient;
  /** Look for the server again after a request reached none: the app takes a new port when it
   * restarts. The client then asks the server found, or stays where it is. Never throws. */
  readonly rediscover: () => Promise<void>;
  /** What the command acts as: a change, a workspace's orchestrator, a project, or none of them
   * (`../change-context.ts`). An operation that needs a change takes it with `inChange`. */
  readonly role: Role;
  /** The caller's environment: the pane's session identity comes from here. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The caller's working directory: relative paths resolve against it. */
  readonly cwd: string;
  /** How the caller's surface spells things, for what an operation tells the caller. */
  readonly surface: Surface;
  /** Aborted when the caller gives up (a cancelled tool call): an operation that waits between
   * requests stops waiting. Its requests are already aborted through the client. */
  readonly signal?: AbortSignal;
};

/** How an operation reads on a command line, beyond `--flag value` for each parameter. */
export type CliShape = {
  /** Parameters given positionally, in order, after the command words. One set by a flag is
   * skipped. The last may be an array parameter, which takes every remaining word. */
  readonly positionals?: readonly string[];
  /** Flags that set a parameter under another name: `--subagent <id>` for `id`. */
  readonly aliases?: Readonly<Record<string, string>>;
  /** A parameter read as a file's text, from `--from <path>` or stdin, rather than a flag. */
  readonly text?: string;
};

/** How a surface spells a parameter in a message, from its schema key (`branchName`). */
export type ParameterName = (key: string) => string;

/** One parameter's value in a call a message spells out (`Surface.invocation`): text, a number,
 * a switch, or a list of words. */
export type InvocationValue = string | number | boolean | readonly string[];

/** How a surface — the CLI, or the MCP tools — spells what an operation's messages refer to, so
 * a message names what the caller can type: `--branch-name` on the CLI, `branchName` in a tool
 * call. Each surface defines its one value beside its grammar. */
export type Surface = {
  /** An operation, as the caller names it: `change repository add`, `change repository.add`. */
  readonly command: (op: AnyOperation) => string;
  /** An operation's parameters. */
  readonly names: (op: AnyOperation) => ParameterName;
  /** The way to name the change an operation acts on: `--change <id>`, `change`. */
  readonly change: string;
  /** A boolean parameter turned on: `--force`, `force: true`. */
  readonly enabled: (key: string) => string;
  /** A call of an operation, for a next step to take: its parameters by key, each as its own type
   * (a list is every word of it, a switch is given only when true), and `change` for the change
   * to act on. */
  readonly invocation: (op: AnyOperation, params: Readonly<Record<string, InvocationValue>>) => string;
  /** How long `subagent await` waits when it is given no wait, in seconds: what a call on this
   * surface can sit through (a foreground shell, a tool call). */
  readonly awaitWaitSeconds: number;
  /** What a `subagent await` timeout adds about a wait longer than a call on this surface can sit
   * through: a shell cuts a foreground command off well before the longest wait. Empty where a
   * call can sit through the longest wait. */
  readonly longAwaitAdvice: string;
};

/** A finished operation: the machine value (`--json`), the human summary (the CLI's output and
 * an MCP tool's answer), and the exit code it ends with. A refusal or failure is not an outcome: it is
 * thrown as a `CliFailure` (or a `ClientError`), which each surface reports its own way. */
export type Outcome = {
  readonly value: unknown;
  readonly human: string;
  readonly exitCode: number;
};

export type Operation<P> = {
  /** Unique and stable, dot-separated in CLI order: `subagent.await`, `harness.profile.list`. */
  readonly name: string;
  /** The CLI words that name it: `["subagent", "await"]`. */
  readonly cliPath: readonly string[];
  readonly audience: Audience;
  /** One line: what it does, for help text and tool descriptions. */
  readonly summary: string;
  /** Whether it acts on a change (which discovery then prefers the owner of) or on none. */
  readonly scope: "change" | "global";
  /** Every parameter carries a `description` annotation: a noun phrase that reads after
   * "needs" in a message, and describes the property in a tool's schema. */
  readonly parameters: Schema.Decoder<P>;
  readonly cli?: CliShape;
  /** The rules the schema cannot state (one parameter only with another, say), checked before
   * any server is asked: a problem is the caller's mistake (usage, exit 2). `name` spells a
   * parameter as the surface does — `--branch-name` on the CLI, `branchName` in a tool call. */
  readonly check?: (params: P, name: ParameterName) => string | undefined;
  readonly run: (context: OperationContext, params: P) => Promise<Outcome>;
};

/** Any operation, for the table: the parameters stay checked inside each definition. */
export type AnyOperation = Operation<any>;

/** Define an operation with its parameter type inferred from its schema. */
export const operation = <P>(definition: Operation<P>): Operation<P> => definition;
