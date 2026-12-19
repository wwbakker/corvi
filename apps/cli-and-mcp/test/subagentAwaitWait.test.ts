import { expect, test } from "bun:test";

import { ClientError, makeCorviClient } from "@corvi/client";
import {
  SUBAGENT_AWAIT_MAX_WAIT_SECONDS,
  SUBAGENT_LONG_POLL_SECONDS,
  type SubagentAwaitResponseDto,
  type SubagentAwaitStatusDto,
} from "@corvi/contracts/subagents";

import { CLI_SURFACE } from "../src/command.ts";
import { CliFailure, EXIT } from "../src/errors.ts";
import { MCP_SURFACE } from "../src/mcp/tools.ts";
import {
  subagentAwait,
  subagentCreate,
  subagentOpen,
  subagentResult,
  subagentSend,
} from "../src/operations/subagent.ts";
import type { OperationContext, Surface } from "../src/operations/types.ts";

/**
 * How `subagent await` spends its wait: whole-second requests of at most one park each, asked
 * again until something settles or the time is up, and what it says of each subagent when nothing
 * did. The server's answers are scripted, so the waiting is the operation's own.
 */
const status = (overrides: Partial<SubagentAwaitStatusDto> = {}): SubagentAwaitStatusDto => ({
  id: "rev-1",
  presence: "attached",
  activity: "working",
  interrupted: false,
  awaitingReply: false,
  turn: 3,
  turnAt: "2026-12-05T21:03:12.000Z",
  ...overrides,
});

const timedOut = (subagents: readonly SubagentAwaitStatusDto[] = [status()]): SubagentAwaitResponseDto => ({
  status: "timeout",
  outcomes: [],
  subagents,
});

const ready: SubagentAwaitResponseDto = {
  status: "ready",
  outcomes: [{ id: "rev-1", status: "ready", reason: "replied", turn: 3, reply: 4 }],
  subagents: [status({ activity: "idle", awaitingReply: true })],
};

/** A context whose server answers each await with the next scripted body, and records the `wait`
 * each request asked for. */
const scripted = (
  answers: readonly SubagentAwaitResponseDto[],
  surface: Surface = MCP_SURFACE,
  signal?: AbortSignal,
): { readonly context: OperationContext; readonly waits: (string | null)[] } => {
  const waits: (string | null)[] = [];
  let index = 0;
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input) => {
      waits.push(new URL(input).searchParams.get("wait"));
      const body = answers[Math.min(index++, answers.length - 1)];
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    },
  });
  return {
    context: {
      client,
      role: { role: "change", changeId: "c-1" },
      env: {},
      cwd: "/",
      rediscover: async () => {},
      surface,
      ...(signal === undefined ? {} : { signal }),
    },
    waits,
  };
};

test("with no wait given, the tool waits 30 minutes and the command line 5, one park per request", async () => {
  expect(MCP_SURFACE.awaitWaitSeconds).toBe(SUBAGENT_AWAIT_MAX_WAIT_SECONDS);
  expect(CLI_SURFACE.awaitWaitSeconds).toBe(300);
  // Each surface's first request asks for one park, not the whole wait.
  for (const surface of [MCP_SURFACE, CLI_SURFACE]) {
    const { context, waits } = scripted([ready], surface);
    expect((await subagentAwait.run(context, { ids: ["rev-1"] })).human).toBe(
      "ready rev-1 (replied turn 3, reply 4)",
    );
    expect(waits).toEqual([String(SUBAGENT_LONG_POLL_SECONDS)]);
  }
});

test("a park that ends with nothing settled is asked again, and the wait ends on the settled answer", async () => {
  // The scripted server ends each park at once, so the floor between requests paces the loop.
  const { context, waits } = scripted([timedOut(), ready]);
  const started = performance.now();
  const outcome = await subagentAwait.run(context, { ids: ["rev-1"], waitSeconds: 5 });
  expect(outcome.human).toBe("ready rev-1 (replied turn 3, reply 4)");
  expect(outcome.exitCode).toBe(0);
  // The whole wait first, then what is left after the floor.
  expect(waits.length).toBe(2);
  expect(waits[0]).toBe("5");
  expect(Number(waits[1])).toBeLessThanOrEqual(4);
  expect(performance.now() - started).toBeGreaterThanOrEqual(900);
});

test("a wait of 0 is one check-in, and one with no status to report is not asked again", async () => {
  const check = scripted([timedOut()]);
  expect((await subagentAwait.run(check.context, { ids: ["rev-1"], waitSeconds: 0 })).exitCode).toBe(6);
  expect(check.waits).toEqual(["0"]);
  // An older server reports no `subagents`: its timeout is the answer.
  const old = scripted([{ status: "timeout", outcomes: [] }]);
  expect((await subagentAwait.run(old.context, { ids: ["rev-1"], waitSeconds: 60 })).human).toMatch(
    /^timeout after \d+s: nothing settled\. Call subagent \{"operation":"await","ids":\["rev-1"\],"waitSeconds":60\} again to keep waiting \(waitSeconds sets how long, up to 1800\)\.$/,
  );
  expect(old.waits).toEqual(["60"]);
  // A wait of one second asks for that second.
  const one = scripted([timedOut()]);
  await subagentAwait.run(one.context, { ids: ["rev-1"], waitSeconds: 1 });
  // ...and is not asked again: the floor would use up what is left.
  expect(one.waits).toEqual(["1"]);
});

test("a cancelled wait stops between requests instead of asking again", async () => {
  const controller = new AbortController();
  const { context, waits } = scripted([timedOut()], MCP_SURFACE, controller.signal);
  const started = performance.now();
  const running = subagentAwait.run(context, { ids: ["rev-1"], waitSeconds: 60 });
  setTimeout(() => controller.abort(), 100);
  expect((await running).exitCode).toBe(6);
  expect(waits).toEqual(["60"]);
  expect(performance.now() - started).toBeLessThan(900);
});

test("a timeout says how each subagent stands", async () => {
  const { context } = scripted([
    timedOut([
      status(),
      status({ id: "rev-2", presence: "detached", activity: "idle", interrupted: true }),
      status({ id: "rev-3", activity: "idle", awaitingReply: true }),
      status({ id: "rev-4", presence: "detached", activity: "idle", turn: undefined, turnAt: undefined }),
      status({ id: "rev-5", presence: "unknown", turnAt: undefined }),
    ]),
  ]);
  const outcome = await subagentAwait.run(context, { waitSeconds: 0 });
  const lines = outcome.human.split("\n");
  expect(lines[0]).toBe(
    'timeout (checked now): nothing settled. Call subagent {"operation":"await"} again to keep waiting (waitSeconds sets how long, up to 1800).',
  );
  // A turn's age is read against the clock, so its words are matched, not computed.
  expect(lines[1]).toMatch(
    /^rev-1: working on turn 3 \(sent 2026-12-05T21:03:12\.000Z, (just now|\d+[mhd] ago)\)$/,
  );
  expect(lines[2]).toMatch(
    /^rev-2: interrupted on turn 3 \(sent 2026-12-05T21:03:12\.000Z, (just now|\d+[mhd] ago)\): its window is gone; send to continue$/,
  );
  expect(lines.slice(3)).toEqual([
    "rev-3: idle, its reply to turn 3 is parked",
    "rev-4: idle, window closed",
    "rev-5: working on turn 3, window unknown (the terminal host cannot be read)",
  ]);
});

test("a turn sent at a moment that does not read as one is not given an age", async () => {
  const { context } = scripted([
    timedOut([status({ turnAt: "not a time" }), status({ id: "rev-2", turnAt: "" })]),
  ]);
  const outcome = await subagentAwait.run(context, { waitSeconds: 0 });
  expect(outcome.human.split("\n").slice(1)).toEqual([
    "rev-1: working on turn 3 (sent not a time)",
    "rev-2: working on turn 3",
  ]);
});

test("a timeout says how long it waited and the call that waits on, as each surface spells it", async () => {
  // The scripted server ends each park at once: two requests a floor apart, then the time is up.
  const cli = await subagentAwait.run(scripted([timedOut()], CLI_SURFACE).context, {
    ids: ["rev-1"],
    waitSeconds: 2,
  });
  expect(cli.exitCode).toBe(6);
  expect(cli.human.split("\n")[0]).toMatch(
    /^timeout after \d+s: nothing settled\. Call corvi subagent await rev-1 --wait-seconds 2 again to keep waiting \(--wait-seconds sets how long, up to 1800; run it in a background shell when that is longer than your shell allows\)\.$/,
  );
  // A wait of the most has nothing longer to offer.
  const controller = new AbortController();
  controller.abort();
  const most = await subagentAwait.run(scripted([timedOut()], MCP_SURFACE, controller.signal).context, {
    ids: ["rev-1"],
    waitSeconds: SUBAGENT_AWAIT_MAX_WAIT_SECONDS,
  });
  expect(most.human.split("\n")[0]).toMatch(
    /^timeout after \d+s: nothing settled\. Call subagent \{"operation":"await","ids":\["rev-1"\],"waitSeconds":1800\} again to keep waiting\.$/,
  );
  // Every subagent, a turn, a switch: the call repeats what was asked, each as its surface types it.
  const all = await subagentAwait.run(scripted([timedOut()], CLI_SURFACE).context, {
    ids: ["rev-1", "rev-2"],
    all: true,
    waitSeconds: 0,
  });
  expect(all.human.split("\n")[0]).toBe(
    "timeout (checked now): nothing settled. Call corvi subagent await rev-1 rev-2 --all again to keep waiting (--wait-seconds sets how long, up to 1800; run it in a background shell when that is longer than your shell allows).",
  );
  const turn = await subagentAwait.run(scripted([timedOut()], MCP_SURFACE).context, {
    ids: ["rev-1"],
    turn: 3,
    waitSeconds: 0,
  });
  expect(turn.human.split("\n")[0]).toBe(
    'timeout (checked now): nothing settled. Call subagent {"operation":"await","ids":["rev-1"],"turn":3} again to keep waiting (waitSeconds sets how long, up to 1800).',
  );
  // With nothing to wait for, awaiting again would not help.
  const none = await subagentAwait.run(scripted([timedOut([])]).context, { waitSeconds: 60 });
  expect(none.human).toBe("timeout: no subagents to wait for");
});

test("a lost turn names the open that delivers it, as each surface calls it", async () => {
  const lost: SubagentAwaitResponseDto = {
    status: "lost",
    outcomes: [{ id: "rev-1", status: "lost", turn: 3 }],
    subagents: [status({ presence: "detached", activity: "idle" })],
  };
  const cli = await subagentAwait.run(scripted([lost], CLI_SURFACE).context, {
    ids: ["rev-1"],
    waitSeconds: 0,
  });
  expect(cli.exitCode).toBe(5);
  expect(cli.human).toBe(
    `lost rev-1 (turn 3): its window is gone; ${CLI_SURFACE.invocation(subagentOpen, { id: "rev-1" })} delivers what is pending`,
  );
  expect(cli.human).toContain("subagent open");
  const mcp = await subagentAwait.run(scripted([lost], MCP_SURFACE).context, {
    ids: ["rev-1"],
    waitSeconds: 0,
  });
  expect(mcp.human).toBe(
    `lost rev-1 (turn 3): its window is gone; ${MCP_SURFACE.invocation(subagentOpen, { id: "rev-1" })} delivers what is pending`,
  );
  expect(mcp.human).not.toBe(cli.human);
});

test("a failed turn is named as one, with why, and exits as no answer", async () => {
  const failed = "You've hit your 5-hour limit · resets 11:40pm (Europe/Amsterdam)";
  const { context } = scripted([
    {
      status: "failed",
      outcomes: [{ id: "rev-1", status: "failed", turn: 1, reply: 2, failed }],
      subagents: [status({ activity: "idle", failed })],
    },
  ]);
  const outcome = await subagentAwait.run(context, { ids: ["rev-1"] });
  expect(outcome.human).toBe(`failed rev-1 (turn 1, reply 2): ${failed} — the turn gave no answer`);
  expect(outcome.exitCode).toBe(5);

  const others = scripted([
    timedOut([status(), status({ id: "rev-2", activity: "idle", turnAt: "", failed })]),
  ]);
  const timeout = await subagentAwait.run(others.context, { all: true, waitSeconds: 0 });
  expect(timeout.human.split("\n").at(-1)).toBe(`rev-2: failed on turn 3: ${failed}`);
});

test("the reply of a failed turn does not read as an answer", async () => {
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async () =>
      new Response(
        JSON.stringify({
          number: 2,
          role: "subagent",
          at: "2026-12-07T21:32:59.657Z",
          body: "(the turn failed: quota exceeded)",
          inReplyTo: 1,
          failed: "quota exceeded",
        }),
        { headers: { "content-type": "application/json" } },
      ),
  });
  const outcome = await subagentResult.run({ ...scripted([]).context, client }, { id: "rev-1", turn: 1 });
  expect(outcome.human).toBe(
    "reply 2 (turn 1 failed)\nfailed, with no answer: quota exceeded\n(the turn failed: quota exceeded)",
  );
});

/** A context whose server is out of reach for the requests `down` says (by index), answers 404 for
 * `refused`, and otherwise answers `ready`. */
const flaky = (
  down: (index: number) => boolean,
  options: { readonly refused?: boolean; readonly signal?: AbortSignal; readonly surface?: Surface } = {},
): { readonly context: OperationContext; readonly requests: () => number } => {
  let index = 0;
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async () => {
      if (down(index++)) throw new TypeError("fetch failed");
      if (options.refused === true)
        return new Response(JSON.stringify({ error: "no subagent rev-9" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      return new Response(JSON.stringify(ready), { headers: { "content-type": "application/json" } });
    },
  });
  return {
    context: {
      client,
      role: { role: "change", changeId: "c-1" },
      env: {},
      cwd: "/",
      rediscover: async () => {},
      surface: options.surface ?? MCP_SURFACE,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
    requests: () => index,
  };
};

test("a server out of reach for a moment is asked again, and the wait ends on its answer", async () => {
  const { context, requests } = flaky((index) => index < 2);
  const outcome = await subagentAwait.run(context, { ids: ["rev-1"], waitSeconds: 30 });
  expect(outcome.human).toBe("ready rev-1 (replied turn 3, reply 4)");
  expect(outcome.exitCode).toBe(0);
  expect(requests()).toBe(3);
});

test("a server out of reach until the deadline ends the wait as unreachable, not refused", async () => {
  const { context, requests } = flaky(() => true, { surface: CLI_SURFACE });
  const run = subagentAwait.run(context, { ids: ["rev-1"], waitSeconds: 2 });
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CliFailure);
  expect((error as CliFailure).exitCode).toBe(EXIT.noServer);
  expect((error as CliFailure).message).toMatch(
    /^the server could not be reached for \ds, so Corvi could not tell how the subagents stand; they may well still be working\. Call corvi subagent await rev-1 --wait-seconds 2 again once the server answers\.$/,
  );
  expect(requests()).toBeGreaterThan(1);
});

test("a cancelled wait does not go on asking a server that is out of reach", async () => {
  const controller = new AbortController();
  const { context, requests } = flaky(() => true, { signal: controller.signal });
  const started = performance.now();
  const running = subagentAwait.run(context, { ids: ["rev-1"], waitSeconds: 60 });
  setTimeout(() => controller.abort(), 100);
  // The caller's own abort, not a server to blame: the request's own error, as it was.
  const error = await running.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ClientError);
  expect((error as ClientError).message).toBe("the server could not be reached");
  expect(requests()).toBeLessThanOrEqual(2);
  expect(performance.now() - started).toBeLessThan(900);
});

test("a server that answers with a refusal ends the wait at once", async () => {
  const { context, requests } = flaky(() => false, { refused: true });
  await expect(subagentAwait.run(context, { ids: ["rev-9"], waitSeconds: 30 })).rejects.toBeInstanceOf(
    ClientError,
  );
  expect(requests()).toBe(1);
});

test("send and create answer with the await for their message, in the tool's spelling", async () => {
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input) =>
      Response.json(
        new URL(input).pathname.endsWith("/messages")
          ? { number: 3, role: "orchestrator", body: "Look again", at: "2026-12-11T00:00:00.000Z" }
          : {
              id: "rev-1",
              changeId: "c-1",
              profile: "workspace:reviewer",
              label: "Reviewer",
              harness: "pi",
              createdBy: "orchestrator",
              createdAt: "2026-12-11T00:00:00.000Z",
              presence: "attached",
              activity: "working",
              interrupted: false,
              awaitingReply: false,
              log: [],
              messages: [{ number: 1, role: "orchestrator", body: "Review", at: "2026-12-11T00:00:00.000Z" }],
            },
      ),
  });
  const context: OperationContext = {
    client,
    role: { role: "change", changeId: "c-1" },
    env: {},
    cwd: "/",
    rediscover: async () => {},
    surface: MCP_SURFACE,
  };
  expect((await subagentSend.run(context, { id: "rev-1", text: "Look again" })).human).toBe(
    'sent to rev-1 (message 3); await its reply with subagent {"operation":"await","ids":["rev-1"],"turn":3}',
  );
  expect((await subagentCreate.run(context, { profile: "workspace:reviewer", prompt: "Review" })).human).toBe(
    'created rev-1 (message 1); await its reply with subagent {"operation":"await","ids":["rev-1"],"turn":1}',
  );
});

test("awaiting a named turn that replied prints the reply after its line", async () => {
  const asked: string[] = [];
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input) => {
      const url = new URL(input);
      const path = `${url.pathname}${url.search}`;
      asked.push(path);
      const body = path.endsWith("/result?turn=3")
        ? {
            number: 4,
            role: "subagent",
            at: "2026-12-05T21:05:00.000Z",
            body: "Nothing needs fixing.",
            inReplyTo: 3,
          }
        : ready;
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    },
  });
  const context: OperationContext = {
    client,
    role: { role: "change", changeId: "c-1" },
    env: {},
    cwd: "/",
    rediscover: async () => {},
    surface: CLI_SURFACE,
  };
  const outcome = await subagentAwait.run(context, { ids: ["rev-1"], turn: 3 });
  expect(outcome.human).toBe("ready rev-1 (replied turn 3, reply 4)\nNothing needs fixing.");
  expect(asked.some((path) => path.endsWith("/result?turn=3"))).toBe(true);
  // With no named turn, await only says who is ready.
  expect((await subagentAwait.run(context, { ids: ["rev-1"] })).human).toBe(
    "ready rev-1 (replied turn 3, reply 4)",
  );
});
