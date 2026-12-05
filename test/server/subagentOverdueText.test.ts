import { expect, test } from "bun:test";

import { makeCorviClient } from "@corvi/client";
import type { ChangeId } from "@corvi/contracts/changes";
import type { SubagentInstanceDto } from "@corvi/contracts/subagents";

import { MCP_SURFACE } from "../../apps/cli-and-mcp/src/mcp/tools.ts";
import { subagentAwait, subagentResult } from "../../apps/cli-and-mcp/src/operations/subagent.ts";
import type { OperationContext } from "../../apps/cli-and-mcp/src/operations/types.ts";

/**
 * What `subagent await` and `subagent result` tell the orchestrator about a turn whose reply looks
 * overdue (its pane has been waiting with no recorded reply): the server's answers are fixed here,
 * so the text is the operations' own.
 */
const waitingSince = "2026-12-05T14:29:22.000Z";

const view = (replyOverdue?: SubagentInstanceDto["replyOverdue"]): SubagentInstanceDto => ({
  id: "rev-1",
  changeId: "c-1",
  profile: "global:reviewer",
  label: "Reviewer",
  harness: "claude",
  createdBy: "orchestrator",
  createdAt: "2026-12-05T14:00:00.000Z",
  presence: "attached",
  activity: "working",
  interrupted: false,
  awaitingReply: false,
  ...(replyOverdue === undefined ? {} : { replyOverdue }),
  log: [],
  messages: [],
});

/** An operation context whose server answers each route with the given body. */
const contextAnswering = (answers: {
  readonly await?: unknown;
  readonly read?: unknown;
  readonly readFails?: boolean;
}): OperationContext => {
  const json = (body: unknown): Response =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input) => {
      const path = new URL(input).pathname;
      if (path.endsWith("/subagents/await")) return json(answers.await);
      if (path.endsWith("/result")) return json(null);
      if (path.endsWith("/subagents/rev-1")) {
        return answers.readFails === true ? new Response("boom", { status: 500 }) : json(answers.read);
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { client, changeId: "c-1" as ChangeId, env: {}, cwd: "/", surface: MCP_SURFACE };
};

const overdueText =
  `rev-1: turn 2 has been waiting since ${waitingSince} with no recorded reply — ` +
  "its reply may not have reached Corvi, or it is asking a question. Read its pane before you spawn another.";

test("an await that times out names the subagents whose reply looks overdue", async () => {
  const outcome = await subagentAwait.run(
    contextAnswering({
      await: { status: "timeout", outcomes: [], overdue: [{ id: "rev-1", turn: 2, waitingSince }] },
    }),
    { ids: ["rev-1"] },
  );
  expect(outcome.human).toBe(`timeout\n${overdueText}`);
  const plain = await subagentAwait.run(contextAnswering({ await: { status: "timeout", outcomes: [] } }), {
    ids: ["rev-1"],
  });
  expect(plain.human).toBe("timeout");
});

test("a result with no reply says when the turn looks finished all the same", async () => {
  const overdue = contextAnswering({ read: view({ turn: 2, waitingSince }) });
  expect((await subagentResult.run(overdue, { id: "rev-1" })).human).toBe(`(no reply yet)\n${overdueText}`);
  expect((await subagentResult.run(overdue, { id: "rev-1", turn: 2 })).human).toBe(
    `(no reply for turn 2 yet)\n${overdueText}`,
  );
  // Another turn's lateness is not this turn's.
  expect((await subagentResult.run(overdue, { id: "rev-1", turn: 1 })).human).toBe(
    "(no reply for turn 1 yet)",
  );
  // Nothing overdue, or a view that cannot be read: the plain answer.
  expect((await subagentResult.run(contextAnswering({ read: view() }), { id: "rev-1" })).human).toBe(
    "(no reply yet)",
  );
  expect((await subagentResult.run(contextAnswering({ readFails: true }), { id: "rev-1" })).human).toBe(
    "(no reply yet)",
  );
});
