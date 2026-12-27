import { expect, test } from "bun:test";

import { ClientError, makeCorviClient } from "@corvi/client";

import { CliFailure, EXIT } from "../src/errors.ts";
import { CLI_SURFACE } from "../src/command.ts";
import { MCP_SURFACE } from "../src/mcp/tools.ts";
import { orchestratorAwait } from "../src/operations/orchestrator.ts";
import { untilAnswered } from "../src/operations/shared.ts";
import type { OperationContext } from "../src/operations/types.ts";

/**
 * The rule both awaits share (`untilAnswered`): a read that reaches no server is asked again until
 * its deadline, and `orchestrator await` follows it like `subagent await`
 * (`subagentAwaitWait.test.ts` covers that one).
 */
const unreachable = (): ClientError => new ClientError({ message: "the server could not be reached" });

test("a read that reaches no server is asked again, and ends on the first answer", async () => {
  let tries = 0;
  const answer = await untilAnswered(
    { rediscover: async () => {} },
    performance.now() + 10_000,
    async () => {
      if (tries++ < 2) throw unreachable();
      return "answered";
    },
    () => new Error("unreachable"),
  );
  expect(answer).toBe("answered");
  expect(tries).toBe(3);
});

test("past the deadline it ends on the unreachable verdict, with how long the server was gone", async () => {
  let tries = 0;
  let gone = -1;
  const ended = await untilAnswered(
    { rediscover: async () => {} },
    performance.now() + 1200,
    async () => {
      tries++;
      throw unreachable();
    },
    (unreachableMs) => {
      gone = unreachableMs;
      return new Error("gone");
    },
  ).catch((error: unknown) => error);
  expect((ended as Error).message).toBe("gone");
  expect(tries).toBeGreaterThan(1);
  expect(gone).toBeGreaterThanOrEqual(1000);
});

test("the time out of reach counts from the failure, not from the healthy park before it", async () => {
  let tries = 0;
  let gone = -1;
  await untilAnswered(
    { rediscover: async () => {} },
    performance.now() + 900,
    async () => {
      // The first request is parked for a while before its server goes away.
      if (tries++ === 0) await new Promise((resolve) => setTimeout(resolve, 600));
      throw unreachable();
    },
    (unreachableMs) => {
      gone = unreachableMs;
      return new Error("gone");
    },
  ).catch(() => undefined);
  expect(gone).toBeGreaterThanOrEqual(0);
  expect(gone).toBeLessThan(600);
});

test("the server is looked for again before each new try, and not after a refusal", async () => {
  const steps: string[] = [];
  const rediscover = async (): Promise<void> => void steps.push("rediscover");
  await untilAnswered(
    { rediscover },
    performance.now() + 10_000,
    async () => {
      steps.push("ask");
      if (steps.length < 3) throw unreachable();
    },
    () => new Error("unreachable"),
  );
  expect(steps).toEqual(["ask", "rediscover", "ask"]);
  steps.length = 0;
  const refusal = new ClientError({ status: 404, message: "no such change" });
  await untilAnswered(
    { rediscover },
    performance.now() + 10_000,
    async () => {
      throw refusal;
    },
    () => new Error("unreachable"),
  ).catch(() => undefined);
  expect(steps).toEqual([]);
});

test("a refusal, another error, or a cancelled call is not asked again", async () => {
  for (const thrown of [
    new ClientError({ status: 404, message: "no such workspace" }),
    new TypeError("bug"),
  ]) {
    let tries = 0;
    const ended = await untilAnswered(
      { rediscover: async () => {} },
      performance.now() + 10_000,
      async () => {
        tries++;
        throw thrown;
      },
      () => new Error("unreachable"),
    ).catch((error: unknown) => error);
    expect(ended).toBe(thrown);
    expect(tries).toBe(1);
  }
  const controller = new AbortController();
  controller.abort();
  const own = unreachable();
  const cancelled = await untilAnswered(
    { signal: controller.signal, rediscover: async () => {} },
    performance.now() + 10_000,
    async () => {
      throw own;
    },
    () => new Error("unreachable"),
  ).catch((error: unknown) => error);
  expect(cancelled).toBe(own);
});

test("orchestrator await rides out a server that is out of reach for a moment", async () => {
  let requests = 0;
  const status = {
    workspace: "w",
    project: "p",
    maxActive: 2,
    active: 0,
    open: 0,
    cooldownSeconds: 60,
    freeSlots: 2,
    queue: [],
    changes: [],
    others: [],
    revision: "r-2",
  };
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async () => {
      if (requests++ < 2) throw new TypeError("fetch failed");
      return Response.json({ outcome: "changed", status });
    },
  });
  const context: OperationContext = {
    client,
    role: { role: "orchestrator", workspace: "w", project: "p" },
    env: {},
    cwd: "/",
    rediscover: async () => {},
    surface: MCP_SURFACE,
  };
  const outcome = await orchestratorAwait.run(context, { since: "r-1" });
  expect(outcome.exitCode).toBe(EXIT.ok);
  expect(outcome.human.split("\n")[0]).toBe("changed");
  expect(requests).toBe(3);
});

test("orchestrator await cancelled while the server is out of reach ends on the request's own error", async () => {
  const controller = new AbortController();
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async () => {
      throw new TypeError("fetch failed");
    },
  });
  const running = orchestratorAwait.run(
    {
      client,
      role: { role: "orchestrator", workspace: "w", project: "p" },
      env: {},
      cwd: "/",
      rediscover: async () => {},
      surface: MCP_SURFACE,
      signal: controller.signal,
    },
    {},
  );
  setTimeout(() => controller.abort(), 100);
  const ended = await running.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(ended).toBeInstanceOf(ClientError);
  expect(ended).not.toBeInstanceOf(CliFailure);
});

test("orchestrator await ends as unreachable once the server's park is up, with the call that awaits again", async () => {
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async () => {
      throw new TypeError("fetch failed");
    },
  });
  const failures: Record<string, string> = {
    cli: "Call corvi orchestrator await --since r-1 --workspace w again once the server answers.",
    mcp: 'Call orchestrator {"operation":"await","since":"r-1","workspace":"w"} again once the server answers.',
  };
  for (const [name, surface] of [
    ["cli", CLI_SURFACE],
    ["mcp", MCP_SURFACE],
  ] as const) {
    const ended = await orchestratorAwait
      .run(
        {
          client,
          role: { role: "orchestrator", workspace: "w", project: "p" },
          env: { CORVI_ORCHESTRATOR_AWAIT_MS: "1200" },
          cwd: "/",
          rediscover: async () => {},
          surface,
        },
        { since: "r-1", workspace: "w" },
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(ended).toBeInstanceOf(CliFailure);
    expect((ended as CliFailure).exitCode).toBe(EXIT.noServer);
    expect((ended as CliFailure).message).toMatch(
      /^the server could not be reached for \ds, so Corvi could not tell how the workspace stands\. /,
    );
    expect((ended as CliFailure).message.endsWith(failures[name]!)).toBe(true);
  }
});
