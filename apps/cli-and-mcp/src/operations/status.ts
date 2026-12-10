/** A host session's agent status, as the harness integrations report it. */
import { Schema } from "effect";

import { CliFailure, EXIT } from "../errors.ts";
import { done } from "./shared.ts";
import { operation } from "./types.ts";

export const status = operation({
  name: "status",
  cliPath: ["status"],
  audience: "integration",
  summary: "this host session's agent status (identity from the pty)",
  scope: "global",
  parameters: Schema.Struct({
    status: Schema.Literals(["working", "waiting", "clear"]).annotate({
      description: "working, waiting or clear",
    }),
    reason: Schema.optionalKey(Schema.Literals(["done", "input"])).annotate({
      description: "why it is waiting: done (the turn settled) or input (it needs you); only with waiting",
    }),
    name: Schema.optionalKey(Schema.String).annotate({ description: "the agent's name (pi, claude, …)" }),
    sessionName: Schema.optionalKey(Schema.String).annotate({ description: "the agent session's title" }),
    agentSession: Schema.optionalKey(Schema.String).annotate({
      description: "the agent's own id of the session it has open, which it resumes that session by",
    }),
    message: Schema.optionalKey(Schema.String).annotate({
      description: "the first sentence of the last answer",
    }),
    blocked: Schema.optionalKey(Schema.Boolean).annotate({
      description: "waiting on a prompt the user has to answer, not at the end of a turn",
    }),
  }),
  cli: { positionals: ["status"] },
  check: (params, name) =>
    params.reason !== undefined && params.status !== "waiting"
      ? `${name("reason")} goes with waiting, not ${params.status}`
      : undefined,
  run: async ({ client, env }, params) => {
    const sessionId = env.CORVI_SESSION_ID;
    const rawIncarnation = env.CORVI_SESSION_INCARNATION;
    const incarnation = rawIncarnation === undefined ? NaN : Number(rawIncarnation);
    if (sessionId === undefined || sessionId === "" || !Number.isInteger(incarnation) || incarnation < 0) {
      throw new CliFailure(
        "no Corvi session: CORVI_SESSION_ID and CORVI_SESSION_INCARNATION are not set (run this inside a Corvi terminal)",
        EXIT.failure,
      );
    }
    await client.terminals.setStatus({
      sessionId,
      incarnation,
      status: params.status,
      ...(params.reason === undefined ? {} : { reason: params.reason }),
      ...(params.name === undefined ? {} : { name: params.name }),
      ...(params.sessionName === undefined ? {} : { sessionName: params.sessionName }),
      ...(params.agentSession === undefined ? {} : { agentSession: params.agentSession }),
      ...(params.message === undefined ? {} : { message: params.message }),
      ...(params.blocked === true ? { blocked: true } : {}),
    });
    return done({ ok: true, status: params.status }, `status ${params.status}`);
  },
});

export const STATUS_OPERATIONS = [status] as const;
