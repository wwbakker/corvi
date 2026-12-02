/**
 * The operation table: every Corvi operation the CLI and the MCP server offer, defined once.
 *
 * Both surfaces go through `perform`, so decoding the parameters, the pre-discovery rules and
 * the outcome are the same whether an operation was typed on a command line or called as a tool.
 */
import { Schema } from "effect";

import { CliFailure, EXIT } from "../errors.ts";
import { ACTION_OPERATIONS } from "./action.ts";
import { CHANGE_OPERATIONS } from "./change.ts";
import { SETUP_OPERATIONS } from "./setup.ts";
import { STATUS_OPERATIONS } from "./status.ts";
import { SUBAGENT_OPERATIONS } from "./subagent.ts";
import type { AnyOperation, Operation, OperationContext, Outcome, ParameterName } from "./types.ts";

export type {
  AnyOperation,
  Audience,
  Operation,
  OperationContext,
  Outcome,
  ParameterName,
  ToolGroup,
} from "./types.ts";

export const OPERATIONS: readonly AnyOperation[] = [
  ...CHANGE_OPERATIONS,
  ...ACTION_OPERATIONS,
  ...SUBAGENT_OPERATIONS,
  ...SETUP_OPERATIONS,
  ...STATUS_OPERATIONS,
];

const BY_NAME: ReadonlyMap<string, AnyOperation> = new Map(OPERATIONS.map((op) => [op.name, op]));

/** The operation with this name. The names are the table's own, so a miss is a bug. */
export const operationNamed = (name: string): AnyOperation => {
  const found = BY_NAME.get(name);
  if (found === undefined) throw new Error(`no operation named ${name}`);
  return found;
};

/** Decode raw parameters and apply the operation's own rules, before any server is asked. A
 * problem is a usage failure (exit 2), worded with the surface's parameter names. */
export const prepare = <P>(op: Operation<P>, raw: unknown, name: ParameterName): P => {
  let params: P;
  try {
    params = Schema.decodeUnknownSync(op.parameters)(raw) as P;
  } catch (error) {
    throw new CliFailure(
      `${op.cliPath.join(" ")}: ${error instanceof Error ? error.message : String(error)}`,
      EXIT.usage,
    );
  }
  const problem = op.check?.(params, name);
  if (problem !== undefined) throw new CliFailure(problem, EXIT.usage);
  return params;
};

/** Run prepared parameters. Refusals and failures are thrown (`CliFailure`, `ClientError`). */
export const perform = <P>(op: Operation<P>, context: OperationContext, params: P): Promise<Outcome> =>
  op.run(context, params);
