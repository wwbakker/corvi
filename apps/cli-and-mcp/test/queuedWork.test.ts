import { expect, test } from "bun:test";

import { makeCorviClient } from "@corvi/client";

import { MCP_SURFACE } from "../src/mcp/tools.ts";
import { scriptRun } from "../src/operations/scriptsAndPrompts.ts";
import { machineList } from "../src/operations/setup.ts";
import { subagentAwait, subagentSend } from "../src/operations/subagent.ts";
import type { OperationContext } from "../src/operations/types.ts";

/**
 * What an agent is told of work that waits for a slot of its pool, and what it says of itself
 * when it asks: the server's answers are fixed here, so the text and the requests are the operations'.
 */
type Sent = { readonly url: string; readonly body: unknown; readonly session: string | null };

const contextAnswering = (
  answers: Readonly<Record<string, unknown>>,
): { readonly context: OperationContext; readonly sent: Sent[] } => {
  const sent: Sent[] = [];
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input, init) => {
      const url = new URL(input);
      sent.push({
        url: `${url.pathname}${url.search}`,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        session: new Headers(init?.headers).get("x-corvi-session"),
      });
      const answer = Object.entries(answers).find(([path]) => url.pathname.endsWith(path));
      return answer === undefined ? new Response("{}", { status: 404 }) : Response.json(answer[1]);
    },
  });
  const context: OperationContext = {
    client,
    rediscover: async () => undefined,
    role: { role: "change", changeId: "c-1" },
    env: { CORVI_SESSION_ID: "w-7" },
    cwd: "/",
    surface: MCP_SURFACE,
  };
  return { context, sent };
};

test("a script asked for by an agent may wait, and the answer says where", async () => {
  const { context, sent } = contextAnswering({
    "/scripts": { submitted: false, started: false, queued: { pool: "host", position: 2 } },
  });
  const { human } = await scriptRun.run(context, { key: "checks" });
  expect(sent[0]?.body).toEqual({ key: "checks", queue: true });
  expect(human).toBe(
    'checks waits for a slot of the pool "host" (number 2 in its queue); it starts by itself',
  );
});

test("a message to a subagent whose window waits still names the turn to await", async () => {
  const { context, sent } = contextAnswering({
    "/messages": {
      number: 3,
      role: "orchestrator",
      body: "Go",
      at: "2026-01-01T00:00:00Z",
      queued: { pool: "host", position: 1 },
    },
  });
  const { human } = await subagentSend.run(context, { id: "rev-1", text: "Go" });
  expect(sent[0]?.body).toEqual({ text: "Go", queue: true });
  expect(human).toContain('it waits for a slot of the pool "host" (next in its queue)');
  expect(human).toContain("await its reply");
});

test("an await names the session that waits, and says which subagents have not started", async () => {
  const { context, sent } = contextAnswering({
    "/subagents/await": {
      status: "timeout",
      outcomes: [],
      subagents: [
        {
          id: "rev-1",
          presence: "detached",
          activity: "idle",
          interrupted: false,
          awaitingReply: false,
          turn: 1,
          queuedAt: "2026-01-01T00:00:00Z",
        },
      ],
    },
  });
  const { human } = await subagentAwait.run(context, { waitSeconds: 0 });
  expect(sent[0]?.session).toBe("w-7");
  expect(human).toContain("rev-1: waits for a slot of its pool since 2026-01-01T00:00:00Z");
  expect(human).not.toContain("window closed");
});

/** This machine, with these pools. */
const machinesWith = (pools: readonly unknown[]): unknown => ({
  machines: [
    {
      id: "local",
      name: "desk",
      local: true,
      connected: true,
      backends: ["host"],
      harnesses: [],
      sessions: 1,
      differences: [],
      pools,
    },
  ],
  unplaced: [],
});

test("the machines and their pools, with what holds them and what cannot start", async () => {
  const { context, sent } = contextAnswering({
    "/machines": machinesWith([
      {
        name: "agents",
        reference: "local/agents",
        workspaces: ["client"],
        activeLimit: 1,
        totalLimit: 3,
        active: 1,
        total: 1,
        sessions: [
          {
            id: "w-1",
            kind: "run",
            change: "c-1",
            window: "w-1",
            label: "checks",
            worker: "local",
            active: true,
          },
        ],
        stuck: false,
        queue: [
          {
            kind: "subagent",
            id: "rev-1",
            change: "c-1",
            label: "Reviewer",
            queuedAt: "2026-01-01T00:00:00Z",
            problem: "its machine is away",
          },
        ],
      },
      {
        name: "free",
        reference: "local/free",
        workspaces: [],
        active: 0,
        total: 2,
        sessions: [],
        stuck: false,
        queue: [],
      },
    ]),
  });
  const { human } = await machineList.run(context, {});
  expect(sent.at(-1)?.url).toBe("/api/machines");
  expect(human.split("\n")).toEqual([
    "desk (this machine)\tconnected",
    "  agents\t1 of 1 working, 1 of 3 open, 1 waiting",
    "    working\trun\tc-1\tchecks",
    "    waiting\tsubagent\tc-1\tReviewer\tsince 2026-01-01T00:00:00Z\tcannot start: its machine is away",
    "  free\t0 working, 2 open",
  ]);
});

test("a pool that cannot move by itself is said to the agent that waits, with what it can do", async () => {
  const { context } = contextAnswering({
    "/subagents/await": {
      status: "timeout",
      outcomes: [],
      subagents: [
        {
          id: "rev-1",
          presence: "detached",
          activity: "idle",
          interrupted: false,
          awaitingReply: false,
          queuedAt: "2026-01-01T00:00:00Z",
          queued: { pool: "host", position: 1, stuck: true },
        },
      ],
    },
    "/machines": machinesWith([
      {
        name: "host",
        reference: "local/host",
        workspaces: [],
        activeLimit: 1,
        totalLimit: 1,
        active: 0,
        total: 1,
        sessions: [],
        queue: [],
        stuck: true,
      },
    ]),
  });
  const { human } = await subagentAwait.run(context, { waitSeconds: 0 });
  expect(human).toContain('rev-1: waits for a slot of the pool "host" (next in its queue)');
  expect(human).toContain("does not start by itself: close a subagent that is done");
  const pools = await machineList.run(context, {});
  expect(pools.human).toContain("cannot move by itself");
});
