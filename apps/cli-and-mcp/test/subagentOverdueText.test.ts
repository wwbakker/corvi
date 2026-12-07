import { expect, test } from "bun:test";

import { makeCorviClient } from "@corvi/client";
import type { SubagentInstanceDto } from "@corvi/contracts/subagents";

import { MCP_SURFACE } from "../src/mcp/tools.ts";
import { subagentAwait, subagentResult, subagentShow } from "../src/operations/subagent.ts";
import type { OperationContext } from "../src/operations/types.ts";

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
  return { client, role: { role: "change", changeId: "c-1" }, env: {}, cwd: "/", surface: MCP_SURFACE };
};

/** A scripted server without `subagents` answers at once, so the tool's wait ends on its first
 * answer: a few seconds at most, however busy the machine. */
const timedOutAfterNothing = String.raw`timeout after \d+s: nothing settled\. Call subagent \{"operation":"await","ids":\["rev-1"\]\} again to keep waiting\.`;
/** `text` exactly, after a timeout's headline. */
const afterHeadline = (text: string): RegExp =>
  new RegExp(
    `^${timedOutAfterNothing}${text === "" ? "" : `\n${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`}$`,
  );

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
  expect(outcome.human).toMatch(afterHeadline(overdueText));
  const plain = await subagentAwait.run(contextAnswering({ await: { status: "timeout", outcomes: [] } }), {
    ids: ["rev-1"],
  });
  expect(plain.human).toMatch(afterHeadline(""));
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

test("an await that times out on a silent turn says the agent reports nothing, and why", async () => {
  const silentSince = "2026-12-06T10:00:00.000Z";
  const cause =
    "Corvi's Antigravity plugin is not installed: ~/.gemini/config/plugins/corvi points at a missing path";
  const outcome = await subagentAwait.run(
    contextAnswering({
      await: { status: "timeout", outcomes: [], overdue: [{ id: "rev-1", turn: 1, silentSince, cause }] },
    }),
    { ids: ["rev-1"] },
  );
  expect(outcome.human).toMatch(
    afterHeadline(
      `rev-1: turn 1 was sent at ${silentSince} and its agent has reported nothing since — ` +
        `Corvi's extension is likely not loaded in it, so its reply will never arrive (${cause}). ` +
        "Read its pane, then close it and create a new subagent once the extension is fixed.",
    ),
  );
  const result = await subagentResult.run(contextAnswering({ read: view({ turn: 1, silentSince }) }), {
    id: "rev-1",
  });
  expect(result.human).toContain("has reported nothing since");
  // `show` says it too, not only `await` and `result`.
  const shown = await subagentShow.run(contextAnswering({ read: view({ turn: 1, silentSince, cause }) }), {
    id: "rev-1",
  });
  expect(shown.human).toContain(`(${cause}). Read its pane`);
});
