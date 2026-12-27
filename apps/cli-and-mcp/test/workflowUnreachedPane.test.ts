import { expect, test } from "bun:test";

import { makeCorviClient } from "@corvi/client";
import type { ChangeWorkflow } from "@corvi/contracts/change-workflow";

import { MCP_SURFACE } from "../src/mcp/tools.ts";
import { workflowAttach, workflowShow } from "../src/operations/workflow.ts";
import type { OperationContext } from "../src/operations/types.ts";

/**
 * Where a pane's questions go is fixed when it opens. A pane opened before its change's workflow
 * said `questions: corvi` has no `inbox` tool and hears of no answer, so the overview it reads
 * (`workflow show`, and `workflow attach`'s answer) tells its agent what to do instead.
 */
const position = { x: 0, y: 0 };

const workflow = (questions?: "corvi"): ChangeWorkflow => ({
  label: "Feature",
  instructions: "",
  ...(questions === undefined ? {} : { questions }),
  start: "plan",
  steps: [{ id: "plan", label: "Plan", kind: "agent", halt: false, instructions: "Plan it.", position }],
  edges: [{ from: "plan" }],
  current: "plan",
  status: "running",
  active: true,
  history: [],
});

const OVERVIEW = 'Workflow "Feature"';

/** A context in a pane with `env`, against a server whose change has `state` as its workflow. */
const paneWith = (
  env: Record<string, string>,
  state: ChangeWorkflow = workflow("corvi"),
): OperationContext => ({
  client: makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (_input, init) =>
      new Response(
        JSON.stringify(
          init?.method === "POST"
            ? { workflow: state, text: "", revision: "r" }
            : { text: OVERVIEW, workflow: state },
        ),
        { headers: { "content-type": "application/json" } },
      ),
  }),
  role: { role: "change", changeId: "c-1" },
  env,
  cwd: "/",
  rediscover: async () => {},
  surface: MCP_SURFACE,
});

const NOTICE = "this pane was opened before it did";

test("a pane opened before its workflow sent questions through Corvi is told how to ask", async () => {
  const shown = await workflowShow.run(paneWith({ CORVI_CHANGE_ID: "c-1" }), {});
  expect(shown.human).toStartWith(
    `${OVERVIEW}\n\nThis workflow sends questions through Corvi, but ${NOTICE}`,
  );
  // The command line, whatever the surface: the tool is what the pane lacks.
  expect(shown.human).toContain("`corvi inbox ask`");
  expect(shown.human).toContain("`corvi inbox read`");
  // Attaching answers with the overview, so an agent that attached the workflow itself hears it too.
  const attached = await workflowAttach.run(paneWith({ CORVI_CHANGE_ID: "c-1" }), { template: "feature" });
  expect(attached.human).toContain(NOTICE);
});

test("a pane the setting reached, or that is not this change's own, is told nothing", async () => {
  const quiet: readonly Record<string, string>[] = [
    // Opened under the setting.
    { CORVI_CHANGE_ID: "c-1", CORVI_QUESTIONS: "corvi" },
    // Another change's pane naming this change.
    { CORVI_CHANGE_ID: "c-2" },
    // A subagent's pane: its questions are its replies to its orchestrator.
    { CORVI_CHANGE_ID: "c-1", CORVI_SUBAGENT_ID: "reviewer" },
    // The orchestrator's pane, and no pane at all.
    { CORVI_ORCHESTRATOR_WORKSPACE: "w", CORVI_ORCHESTRATOR_PROJECT: "p", CORVI_CHANGE_ID: "c-1" },
    {},
  ];
  for (const env of quiet) {
    expect((await workflowShow.run(paneWith(env), {})).human).toBe(OVERVIEW);
  }
  // A workflow that leaves questions to the harness has nothing to say.
  expect((await workflowShow.run(paneWith({ CORVI_CHANGE_ID: "c-1" }, workflow()), {})).human).toBe(OVERVIEW);
});
