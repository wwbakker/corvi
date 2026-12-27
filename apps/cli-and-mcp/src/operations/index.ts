/**
 * The operation table: every Corvi operation the CLI and the MCP server offer, defined once.
 *
 * Both surfaces go through `perform`, so decoding the parameters, the pre-discovery rules and
 * the outcome are the same whether an operation was typed on a command line or called as a tool.
 */
import { Schema } from "effect";

import { CliFailure, EXIT } from "../errors.ts";
import { parameterSpecs } from "./parameters.ts";
import { SCRIPT_AND_PROMPT_OPERATIONS } from "./scriptsAndPrompts.ts";
import { BROWSER_OPERATIONS } from "./browser.ts";
import { CHANGE_OPERATIONS } from "./change.ts";
import { EVENT_OPERATIONS } from "./events.ts";
import { FEEDBACK_OPERATIONS } from "./feedback.ts";
import { INBOX_OPERATIONS } from "./inbox.ts";
import { ORCHESTRATOR_OPERATIONS } from "./orchestrator.ts";
import { PROJECT_OPERATIONS } from "./project.ts";
import { SETUP_OPERATIONS } from "./setup.ts";
import { STATUS_OPERATIONS } from "./status.ts";
import { SUBAGENT_OPERATIONS } from "./subagent.ts";
import { TERMINAL_OPERATIONS } from "./terminal.ts";
import { WORKFLOW_FILE_OPERATIONS, WORKFLOW_OPERATIONS } from "./workflow.ts";
import type { AnyOperation, Operation, OperationContext, Outcome, Surface } from "./types.ts";

export type {
  AnyOperation,
  Audience,
  Operation,
  OperationContext,
  Outcome,
  CliShape,
  InvocationValue,
  ParameterName,
  Surface,
  ToolGroup,
} from "./types.ts";
export { ORCHESTRATOR_TOOL_GROUPS, PROJECT_TOOL_GROUPS } from "./types.ts";
export { parameterSpecs, type ParameterSpec, type ParameterType } from "./parameters.ts";
export { inboxNoticeFor } from "./inbox.ts";

export const OPERATIONS: readonly AnyOperation[] = [
  ...CHANGE_OPERATIONS,
  ...WORKFLOW_OPERATIONS,
  ...SCRIPT_AND_PROMPT_OPERATIONS,
  ...TERMINAL_OPERATIONS,
  ...BROWSER_OPERATIONS,
  ...SUBAGENT_OPERATIONS,
  ...SETUP_OPERATIONS,
  ...WORKFLOW_FILE_OPERATIONS,
  ...FEEDBACK_OPERATIONS,
  ...INBOX_OPERATIONS,
  ...ORCHESTRATOR_OPERATIONS,
  ...PROJECT_OPERATIONS,
  ...EVENT_OPERATIONS,
  ...STATUS_OPERATIONS,
];

const BY_NAME: ReadonlyMap<string, AnyOperation> = new Map(OPERATIONS.map((op) => [op.name, op]));

/** The operation with this name. The names are the table's own, so a miss is a bug. */
export const operationNamed = (name: string): AnyOperation => {
  const found = BY_NAME.get(name);
  if (found === undefined) throw new Error(`no operation named ${name}`);
  return found;
};

/** The first key a decode failure points at, if it points at one. */
const failingKey = (error: unknown): string | undefined => {
  const visit = (issue: unknown): string | undefined => {
    if (typeof issue !== "object" || issue === null) return undefined;
    const { path, issues, issue: inner } = issue as { path?: unknown; issues?: unknown; issue?: unknown };
    if (Array.isArray(path) && typeof path[0] === "string") return path[0];
    if (Array.isArray(issues)) {
      for (const one of issues) {
        const found = visit(one);
        if (found !== undefined) return found;
      }
    }
    return visit(inner);
  };
  return visit((error as { issue?: unknown }).issue);
};

/** Decode raw parameters and apply the operation's own rules, before any server is asked. A
 * problem is a usage failure (exit 2), worded as the caller's surface names the operation and its
 * parameters: a missing or malformed parameter says what it needs, from its description.
 * `rules: false` only decodes: for parameters that are not all known yet. */
export const prepare = <P>(
  op: Operation<P>,
  raw: unknown,
  surface: Surface,
  options: { readonly rules?: boolean } = {},
): P => {
  const name = surface.names(op);
  const command = surface.command(op);
  let params: P;
  try {
    params = Schema.decodeUnknownSync(op.parameters)(raw) as P;
  } catch (error) {
    const key = failingKey(error);
    const spec = key === undefined ? undefined : parameterSpecs(op).find((one) => one.key === key);
    // A number that was given is named: without it, one out of range reads as one left out.
    const given =
      spec !== undefined && (spec.type === "integer" || spec.type === "number")
        ? (raw as Readonly<Record<string, unknown>>)[spec.key]
        : undefined;
    throw new CliFailure(
      spec === undefined
        ? `${command}: ${error instanceof Error ? error.message : String(error)}`
        : `${command} needs ${name(spec.key)}: ${spec.description}${given === undefined ? "" : ` (got ${String(given)})`}`,
      EXIT.usage,
    );
  }
  const problem = options.rules === false ? undefined : op.check?.(params, name);
  if (problem !== undefined) throw new CliFailure(problem, EXIT.usage);
  return params;
};

/** Run prepared parameters. Refusals and failures are thrown (`CliFailure`, `ClientError`). */
export const perform = <P>(op: Operation<P>, context: OperationContext, params: P): Promise<Outcome> =>
  op.run(context, params);
