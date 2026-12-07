import { expect, test } from "bun:test";

import { ClientError, makeCorviClient } from "@corvi/client";
import type { ChangeWorkflow } from "@corvi/contracts/change-workflow";

import { CLI_SURFACE } from "../src/command.ts";
import { CliFailure, EXIT } from "../src/errors.ts";
import { MCP_SURFACE } from "../src/mcp/tools.ts";
import { workflowDone } from "../src/operations/workflow.ts";
import type { OperationContext, Surface } from "../src/operations/types.ts";

/**
 * A note typed where the outcome goes (`workflow done "fixed it"`) is refused by the server as an
 * unknown outcome; the refusal then says where a note goes, as the caller's surface spells it.
 * Any other refusal — a user step, a halt, the workflow off — is left as the server said it.
 */
const position = { x: 0, y: 0 };

const workflow = (overrides: Partial<ChangeWorkflow> = {}): ChangeWorkflow => ({
  label: "Feature",
  instructions: "",
  start: "plan",
  steps: [
    { id: "plan", label: "Plan", kind: "agent", halt: false, instructions: "Plan it.", position },
    { id: "implement", label: "Implement", kind: "agent", halt: false, instructions: "Do it.", position },
  ],
  edges: [{ from: "plan", to: "implement" }, { from: "implement" }],
  current: "plan",
  status: "running",
  active: true,
  history: [],
  ...overrides,
});

const OUTCOME_REFUSAL = '"Plan" has no named outcomes: finish it without one';

/** A context whose server refuses the move with `refusal` (as `status`) and answers the guide with
 * `state`. */
const refusing = (
  surface: Surface,
  state: ChangeWorkflow | null = workflow(),
  refusal = OUTCOME_REFUSAL,
  status = 400,
): OperationContext => ({
  client: makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input, init) => {
      const json = { "content-type": "application/json" };
      if ((init?.method ?? "GET") === "GET")
        return new Response(JSON.stringify({ text: "", workflow: state }), { headers: json });
      return new Response(JSON.stringify({ error: refusal }), { status, headers: json });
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

test("a refusal that is not about the outcome gets no hint", async () => {
  const userStep = workflow({
    steps: [
      { id: "plan", label: "Plan", kind: "user", halt: false, instructions: "", position },
      { id: "implement", label: "Implement", kind: "agent", halt: false, instructions: "", position },
    ],
  });
  const cases: readonly (ChangeWorkflow | null)[] = [
    userStep,
    workflow({ status: "waiting" }),
    workflow({ active: false }),
    workflow({ status: "finished" }),
    null,
  ];
  for (const state of cases) {
    const error = await failureOf(
      workflowDone.run(refusing(CLI_SURFACE, state, "refused for another reason"), { outcome: "approved" }),
    );
    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).message).toBe("refused for another reason");
  }
});

test("an outcome the step does have, refused anyway, gets no hint", async () => {
  const review = workflow({
    edges: [
      { from: "plan", to: "implement", outcome: "approved" },
      { from: "plan", outcome: "dropped" },
      { from: "implement" },
    ],
  });
  const error = await failureOf(
    workflowDone.run(refusing(CLI_SURFACE, review, "refused for another reason"), { outcome: "approved" }),
  );
  expect(error).toBeInstanceOf(ClientError);
});

test("an error that is not a refusal is left alone", async () => {
  const error = await failureOf(
    workflowDone.run(refusing(CLI_SURFACE, workflow(), "boom", 500), { outcome: "fixed it" }),
  );
  expect(error).toBeInstanceOf(ClientError);
});
