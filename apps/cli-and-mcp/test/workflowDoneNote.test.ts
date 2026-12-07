import { expect, test } from "bun:test";

import { ClientError, makeCorviClient } from "@corvi/client";
import type { WorkflowRefusalReason } from "@corvi/contracts/change-workflow";

import { CLI_SURFACE } from "../src/command.ts";
import { CliFailure, EXIT } from "../src/errors.ts";
import { MCP_SURFACE } from "../src/mcp/tools.ts";
import { workflowDone } from "../src/operations/workflow.ts";
import type { OperationContext, Surface } from "../src/operations/types.ts";

/**
 * A note typed where the outcome goes (`workflow done "fixed it"`) is refused by the server as an
 * unknown outcome; the refusal then says where a note goes, as the caller's surface spells it.
 * Any other refusal — a user step, a halt, the workflow off — is left as the server said it. The
 * server names the reason in its answer, so the hint costs no second request.
 */
const OUTCOME_REFUSAL = '"Plan" has no named outcomes: finish it without one';

/** A context whose server refuses the move with `body` (as `status`), and answers nothing else:
 * a request other than the move fails the test. */
const refusing = (
  surface: Surface,
  body: { readonly error: string; readonly reason?: WorkflowRefusalReason } = {
    error: OUTCOME_REFUSAL,
    reason: "unknown-outcome",
  },
  status = 400,
): OperationContext => ({
  client: makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input, init) => {
      if (init?.method !== "POST") throw new Error(`unexpected request: ${init?.method ?? "GET"} ${input}`);
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    },
  }),
  role: { role: "change", changeId: "c-1" },
  env: {},
  cwd: "/",
  surface,
});

const failureOf = async (run: Promise<unknown>): Promise<unknown> => {
  try {
    await run;
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal");
};

test("an outcome refused without a note says where a note goes, on each surface", async () => {
  for (const [surface, note] of [
    [CLI_SURFACE, "--note"],
    [MCP_SURFACE, "note"],
  ] as const) {
    const error = await failureOf(workflowDone.run(refusing(surface), { outcome: "fixed it" }));
    expect(error).toBeInstanceOf(CliFailure);
    expect((error as CliFailure).message).toBe(
      `${OUTCOME_REFUSAL} — if "fixed it" was meant as a note, pass it as ${note}`,
    );
    expect((error as CliFailure).exitCode).toBe(EXIT.refused);
  }
});

test("with a note given, or no outcome, the refusal is left as the server said it", async () => {
  for (const params of [{ outcome: "fixed it", note: "x" }, {}]) {
    const error = await failureOf(workflowDone.run(refusing(CLI_SURFACE), params));
    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).message).toBe(OUTCOME_REFUSAL);
  }
});

test("a refusal for another reason, or with none, gets no hint", async () => {
  const reasons: readonly (WorkflowRefusalReason | undefined)[] = [
    "user-step",
    "halted",
    "off",
    "finished",
    "needs-outcome",
    "invalid",
    // A plain 400: no workflow attached, or a server that names no reason.
    undefined,
  ];
  for (const reason of reasons) {
    const body = { error: "refused for another reason", ...(reason === undefined ? {} : { reason }) };
    const error = await failureOf(workflowDone.run(refusing(CLI_SURFACE, body), { outcome: "approved" }));
    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).message).toBe("refused for another reason");
  }
});

test("an error that is not a refusal is left alone", async () => {
  const error = await failureOf(
    workflowDone.run(refusing(CLI_SURFACE, { error: "boom" }, 500), { outcome: "fixed it" }),
  );
  expect(error).toBeInstanceOf(ClientError);
});
