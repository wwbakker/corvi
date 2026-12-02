/**
 * `corvi mcp` end to end: the real process, spoken to over stdio as a harness would, against a
 * real isolated server found the way the CLI finds one (its instance record, no URL given).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { serverEnv, startTestServer, stopTestServer, testTempDir } from "../helpers.ts";

const CHANGE_ID = "MCP-1";
const SUBAGENT_ID = "seed-1";

let tmp: string;
let server: ReturnType<typeof Bun.spawn> | undefined;

type Message = {
  readonly id?: number;
  readonly method?: string;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message: string };
  readonly params?: Record<string, unknown>;
};

type ToolAnswer = {
  readonly isError?: boolean;
  readonly content: readonly { readonly text: string }[];
  readonly structuredContent?: { readonly value: unknown };
};

type Harness = {
  readonly proc: ReturnType<typeof Bun.spawn> & { readonly stdin: import("bun").FileSink };
  readonly send: (message: Record<string, unknown>) => void;
  readonly until: (predicate: (message: Message) => boolean, timeoutMs?: number) => Promise<Message>;
  readonly request: (method: string, params?: Record<string, unknown>) => Promise<Message>;
  readonly initialize: () => Promise<Message>;
  readonly call: (name: string, args: Record<string, unknown>) => Promise<ToolAnswer>;
  readonly nextId: () => number;
};

/** A harness's side of the conversation: send requests, collect what comes back. */
const connect = (env: Record<string, string | undefined>): Harness => {
  // Through the shim, as a harness starts it: Node with type stripping where it has it.
  const proc = Bun.spawn(["sh", "apps/cli-and-mcp/bin/corvi", "mcp"], {
    cwd: resolve("."),
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const received: Message[] = [];
  const waiters: (() => void)[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line !== "") received.push(JSON.parse(line) as Message);
        newline = buffer.indexOf("\n");
      }
      for (const wake of waiters.splice(0)) wake();
    }
  })();
  let nextId = 1;
  const send = (message: Record<string, unknown>): void => {
    void proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    void proc.stdin.flush();
  };
  const until = async (predicate: (message: Message) => boolean, timeoutMs = 20_000): Promise<Message> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = received.find(predicate);
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`no matching message; received ${JSON.stringify(received)}`);
      await Promise.race([
        new Promise<void>((wake) => waiters.push(wake)),
        new Promise((wake) => setTimeout(wake, 100)),
      ]);
    }
  };
  const request = async (method: string, params: Record<string, unknown> = {}): Promise<Message> => {
    const id = nextId++;
    send({ id, method, params });
    return until((message) => message.id === id);
  };
  const initialize = async (): Promise<Message> => {
    const answer = await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    send({ method: "notifications/initialized" });
    return answer;
  };
  type ToolAnswer = {
    isError?: boolean;
    content: { text: string }[];
    structuredContent?: { value: unknown };
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolAnswer> =>
    (await request("tools/call", { name, arguments: args })).result as ToolAnswer;
  return { proc, send, until, request, initialize, call, nextId: () => nextId++ };
};

/** The pane's environment: the change and the isolated state root, and no server URL, so each
 * call finds the server through its instance record. */
const paneEnv = (extra: Record<string, string> = {}): Record<string, string | undefined> => {
  const env = serverEnv(tmp, { CORVI_CHANGE_ID: CHANGE_ID, ...extra });
  delete env.CORVI_URL;
  delete env.CORVI_PORT;
  return env;
};

beforeAll(async () => {
  tmp = await testTempDir("mcp");
  const changeDir = join(tmp, "changes", CHANGE_ID);
  await mkdir(changeDir, { recursive: true });
  await writeFile(
    join(changeDir, "change.json"),
    JSON.stringify({
      id: CHANGE_ID,
      branch: CHANGE_ID,
      title: "MCP test",
      state: "Ideation",
      createdAt: "2026-01-01T00:00:00.000Z",
      formatVersion: 2,
      checkouts: [],
    }),
    "utf8",
  );
  const subagentDir = join(changeDir, "subagents", SUBAGENT_ID);
  await mkdir(subagentDir, { recursive: true });
  await writeFile(
    join(subagentDir, "session.json"),
    JSON.stringify({
      id: SUBAGENT_ID,
      changeId: CHANGE_ID,
      profile: "builtin:reviewer",
      label: "Reviewer",
      harness: "pi",
      createdBy: "orchestrator",
      createdAt: "2026-01-01T00:00:00.000Z",
      log: [{ kind: "created", at: "2026-01-01T00:00:00.000Z" }],
    }),
    "utf8",
  );
  // A second subagent whose prompt is not picked up yet, with its window open: nobody to
  // deliver to and nothing lost, so an await on it parks.
  const parkedDir = join(changeDir, "subagents", "parked-1");
  await mkdir(parkedDir, { recursive: true });
  await writeFile(
    join(parkedDir, "session.json"),
    JSON.stringify({
      id: "parked-1",
      changeId: CHANGE_ID,
      profile: "builtin:reviewer",
      label: "Reviewer",
      harness: "pi",
      createdBy: "orchestrator",
      createdAt: "2026-01-01T00:00:00.000Z",
      window: "parked-1-window",
      log: [{ kind: "created", at: "2026-01-01T00:00:00.000Z" }],
    }),
    "utf8",
  );
  await writeFile(
    join(parkedDir, "001-orchestrator.md"),
    "---\nfrom: orchestrator\nat: 2026-01-01T00:00:00.000Z\n---\nNot picked up yet\n",
    "utf8",
  );
});

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test("initialize and tools/list answer with no server running: four tools, the change named", async () => {
  const client = connect(paneEnv());
  try {
    const init = await client.initialize();
    expect(String(init.result?.instructions)).toContain(`Corvi change ${CHANGE_ID}`);
    const listed = await client.request("tools/list");
    const tools = (listed.result?.tools ?? []) as {
      name: string;
      description: string;
      inputSchema: { type: string; properties: Record<string, unknown>; required: string[] };
    }[];
    expect(tools.map((tool) => tool.name)).toEqual(["change", "subagent", "action", "setup"]);
    for (const tool of tools) {
      // A plain object at the top level, which every harness's model API accepts.
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.required).toEqual(["operation"]);
      expect(JSON.stringify(tool.inputSchema)).not.toContain('"anyOf"');
    }
    expect(tools[0]!.description).toContain(CHANGE_ID);
    expect(tools[1]!.description).toContain("Await the turn you sent");
    // The integrations' protocol is not offered to the model.
    const operations = tools.flatMap(
      (tool) => (tool.inputSchema.properties.operation as { enum: string[] }).enum,
    );
    expect(operations).not.toContain("next");
    expect(operations).not.toContain("turn");
    expect(operations.some((name) => name.startsWith("status"))).toBe(false);

    // With no server, a call is an error result saying so, not a crash.
    const answer = await client.call("change", { operation: "show" });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("no Corvi server answered");
  } finally {
    client.proc.stdin.end();
    await client.proc.exited;
  }
});

test("a call round-trips through the server, and a restarted server is found again", async () => {
  ({ server } = await startTestServer(tmp, { cwd: resolve("."), stderr: "pipe" }));
  const client = connect(paneEnv());
  try {
    await client.initialize();
    const shown = await client.call("change", { operation: "show" });
    expect(shown.isError).toBe(false);
    expect(shown.content[0]!.text).toContain(`id:      ${CHANGE_ID}`);
    expect((shown.structuredContent?.value as { id: string }).id).toBe(CHANGE_ID);

    // The server goes away and comes back on another port: the next call finds it.
    await stopTestServer(server, tmp);
    ({ server } = await startTestServer(tmp, { cwd: resolve("."), stderr: "pipe" }));
    const listed = await client.call("subagent", { operation: "list" });
    expect(listed.isError).toBe(false);
    expect(listed.content[0]!.text).toContain(SUBAGENT_ID);
  } finally {
    client.proc.stdin.end();
    await client.proc.exited;
  }
});

test("mistakes and refusals are error results naming what went wrong", async () => {
  const client = connect(paneEnv());
  try {
    await client.initialize();
    const misplaced = await client.call("subagent", { operation: "list", text: "hello" });
    expect(misplaced.isError).toBe(true);
    expect(misplaced.content[0]!.text).toContain("subagent list does not take text");

    const rule = await client.call("subagent", { operation: "await", ids: ["a", "b"], turn: 1 });
    expect(rule.isError).toBe(true);
    expect(rule.content[0]!.text).toContain("subagent await turn waits for one named subagent");

    const unknown = await client.call("subagent", { operation: "show", id: "no-such-subagent" });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain("refused");

    const noOperation = await client.call("action", {});
    expect(noOperation.isError).toBe(true);
    expect(noOperation.content[0]!.text).toContain("action needs operation: one of list, run");

    // Null for an absent optional field, as some clients send, is no field at all.
    const result = await client.call("subagent", { operation: "result", id: SUBAGENT_ID, turn: null });
    expect(result.isError).toBe(false);
  } finally {
    client.proc.stdin.end();
    await client.proc.exited;
  }
});

test("a long call sends progress, a cancelled one stops, and stdin closing ends the process", async () => {
  // The parked subagent is never ready, so the await runs until it is cancelled.
  const client = connect(paneEnv({ CORVI_MCP_PROGRESS_MS: "200" }));
  await client.initialize();
  const id = client.nextId();
  client.send({
    id,
    method: "tools/call",
    params: {
      name: "subagent",
      arguments: { operation: "await", ids: ["parked-1"] },
      _meta: { progressToken: "await-1" },
    },
  });
  const progress = await client.until(
    (message) => message.method === "notifications/progress" && message.params?.progressToken === "await-1",
  );
  expect(progress.params?.progress).toBeGreaterThan(0);

  client.send({ method: "notifications/cancelled", params: { requestId: id, reason: "test" } });
  // The server keeps serving after the cancel.
  const after = await client.call("change", { operation: "show" });
  expect(after.isError).toBe(false);

  client.proc.stdin.end();
  expect(await client.proc.exited).toBe(0);
});
