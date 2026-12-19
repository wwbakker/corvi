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

const view = (
  replyOverdue?: SubagentInstanceDto["replyOverdue"],
  pane?: SubagentInstanceDto["pane"],
): SubagentInstanceDto => ({
  id: "rev-1",
  changeId: "c-1",
  profile: "workspace:reviewer",
  label: "Reviewer",
  harness: "claude",
  createdBy: "orchestrator",
  createdAt: "2026-12-05T14:00:00.000Z",
  presence: "attached",
  activity: "working",
  interrupted: false,
  awaitingReply: false,
  ...(replyOverdue === undefined ? {} : { replyOverdue }),
  ...(pane === undefined ? {} : { pane }),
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
  return {
    client,
    role: { role: "change", changeId: "c-1" },
    env: {},
    cwd: "/",
    surface: MCP_SURFACE,
    rediscover: async () => {},
  };
};

/** A scripted server without `subagents` answers at once, so the tool's wait ends on its first
 * answer: a few seconds at most, however busy the machine. */
const timedOutAfterNothing = String.raw`timeout after \d+s: nothing settled\. Call subagent \{"operation":"await","ids":\["rev-1"\]\} again to keep waiting\.`;
/** `text` exactly, after a timeout's headline. */
const afterHeadline = (text: string): RegExp =>
  new RegExp(
    `^${timedOutAfterNothing}${text === "" ? "" : `\n${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`}$`,
  );

const screenCall = 'subagent {"operation":"screen","id":"rev-1"}';
const readPane = `Read its pane (${screenCall})`;
const overdueText =
  `rev-1: turn 2 has been waiting since ${waitingSince} with no recorded reply — ` +
  `its reply may not have reached Corvi, or it is asking a question. ${readPane} before you spawn another.`;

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
        `${readPane}, then close it and create a new subagent once the extension is fixed.`,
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
  expect(shown.human).toContain(`(${cause}). ${readPane}`);
});

test("a turn blocked on a prompt in its pane is named as that, not as a lost reply", async () => {
  const blockedText =
    `rev-1: turn 2 is blocked on a prompt in its pane since ${waitingSince} — ` +
    `it goes on once the prompt is answered there. Ask the user to answer it (${screenCall} shows it); do not spawn another.`;
  const outcome = await subagentAwait.run(
    contextAnswering({
      await: {
        status: "timeout",
        outcomes: [],
        overdue: [{ id: "rev-1", turn: 2, waitingSince, blocked: true }],
      },
    }),
    { ids: ["rev-1"] },
  );
  expect(outcome.human).toMatch(afterHeadline(blockedText));
  const shown = await subagentShow.run(
    contextAnswering({ read: view({ turn: 2, waitingSince, blocked: true }) }),
    { id: "rev-1" },
  );
  expect(shown.human.split("\n").at(-1)).toBe(blockedText);
});

test("show and a timed-out await say what a subagent's pane last reported", async () => {
  const at = new Date(Date.now() - 3 * 60_000).toISOString();
  const shown = await subagentShow.run(
    contextAnswering({ read: view(undefined, { status: "working", at, message: "Running the tests." }) }),
    { id: "rev-1" },
  );
  expect(shown.human.split("\n")).toEqual([
    "rev-1\tattached\tworking",
    "harness profile: claude (the settings default decides)",
    "its pane reported working 3m ago: Running the tests.",
  ]);
  // A pane that has reported nothing adds no line.
  expect((await subagentShow.run(contextAnswering({ read: view() }), { id: "rev-1" })).human).not.toContain(
    "its pane",
  );
  const awaited = await subagentAwait.run(
    contextAnswering({
      await: {
        status: "timeout",
        outcomes: [],
        subagents: [
          {
            id: "rev-1",
            presence: "attached",
            activity: "working",
            interrupted: false,
            awaitingReply: false,
            turn: 2,
            pane: { status: "waiting", at, blocked: true },
          },
        ],
      },
    }),
    { ids: ["rev-1"], waitSeconds: 0 },
  );
  expect(awaited.human.split("\n")[1]).toBe(
    "rev-1: working on turn 2; its pane reported waiting on a prompt of its own 3m ago",
  );
});

test("an interrupted subagent says how its window ended", async () => {
  // As the host records a session that ended by itself: with signal 0, which is no signal.
  const windowEnded = { at: "2026-12-06T16:23:05.000Z", exitCode: 1, signal: 0 };
  const endedText = `its window ended at 2026-12-06T16:23:05.000Z (exit code 1); ${screenCall} shows its last screen, if Corvi still has it`;
  const status = {
    id: "rev-1",
    presence: "detached",
    activity: "idle",
    interrupted: true,
    awaitingReply: false,
    turn: 2,
    windowEnded,
  };
  const settled = await subagentAwait.run(
    contextAnswering({
      await: {
        status: "interrupted",
        outcomes: [{ id: "rev-1", status: "interrupted", turn: 2 }],
        subagents: [status],
      },
    }),
    { ids: ["rev-1"] },
  );
  expect(settled.human).toBe(`interrupted rev-1 (turn 2): ${endedText}`);
  // A check-in on several: the status line says it, and a signal reads as one.
  const checked = await subagentAwait.run(
    contextAnswering({
      await: {
        status: "timeout",
        outcomes: [],
        subagents: [{ ...status, windowEnded: { exitCode: 0, signal: 9 } }],
      },
    }),
    { ids: ["rev-1"], waitSeconds: 0 },
  );
  expect(checked.human.split("\n")[1]).toBe(
    `rev-1: interrupted on turn 2: its window ended (signal 9); ${screenCall} shows its last screen, if Corvi still has it; send to continue`,
  );
  // An end the host no longer knows reads as before.
  const unknown = await subagentAwait.run(
    contextAnswering({
      await: {
        status: "interrupted",
        outcomes: [{ id: "rev-1", status: "interrupted", turn: 2 }],
        subagents: [{ ...status, windowEnded: undefined }],
      },
    }),
    { ids: ["rev-1"] },
  );
  expect(unknown.human).toBe("interrupted rev-1 (turn 2)");
  const shown = await subagentShow.run(
    contextAnswering({
      read: { ...view(), presence: "detached", activity: "idle", interrupted: true, windowEnded },
    }),
    { id: "rev-1" },
  );
  expect(shown.human.split("\n").at(-1)).toBe(endedText);
});

test("a turn whose pane reported working and then went quiet is not blamed on the extension", async () => {
  const quietSince = "2026-12-11T00:01:00.000Z";
  const quietText =
    `rev-1: turn 3 reported working until ${quietSince} and has reported nothing since — ` +
    "it may be busy in one long call, or its reports stopped reaching Corvi. " +
    `${readPane}: it shows whether it is still at work. Do not spawn another while it is.`;
  const outcome = await subagentAwait.run(
    contextAnswering({
      await: { status: "timeout", outcomes: [], overdue: [{ id: "rev-1", turn: 3, quietSince }] },
    }),
    { ids: ["rev-1"] },
  );
  expect(outcome.human).toMatch(afterHeadline(quietText));
  expect(outcome.human).not.toContain("extension is likely not loaded");
  const result = await subagentResult.run(contextAnswering({ read: view({ turn: 3, quietSince }) }), {
    id: "rev-1",
  });
  expect(result.human).toBe(`(no reply yet)\n${quietText}`);
});
