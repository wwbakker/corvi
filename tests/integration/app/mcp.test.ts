/**
 * `corvi mcp` end to end: the real process, spoken to over stdio as a harness would, against a
 * real isolated server found the way the CLI finds one (its instance record, no URL given).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  openLiveSubagentSession,
  serverEnv,
  startTestServer,
  stopTestServer,
  testTempDir,
} from "../helpers.ts";
import { toolGroupsFor } from "../../../apps/cli-and-mcp/src/mcp/tools.ts";

const CHANGE_ID = "MCP-1";
const SUBAGENT_ID = "seed-1";

let tmp: string;
let server: ReturnType<typeof Bun.spawn> | undefined;
/** The running server's address, for what a test does as the user (the page's routes). */
let url: string;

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
  readonly structuredContent?: unknown;
};

type Harness = {
  readonly proc: ReturnType<typeof Bun.spawn> & { readonly stdin: import("bun").FileSink };
  readonly send: (message: Record<string, unknown>) => void;
  readonly until: (predicate: (message: Message) => boolean, timeoutMs?: number) => Promise<Message>;
  readonly request: (method: string, params?: Record<string, unknown>) => Promise<Message>;
  readonly initialize: () => Promise<Message>;
  readonly call: (name: string, args: Record<string, unknown>) => Promise<ToolAnswer>;
  readonly nextId: () => number;
  /** Everything received so far. */
  readonly received: () => readonly Message[];
};

/** A harness's side of the conversation: send requests, collect what comes back. */
const connect = (env: Record<string, string | undefined>, cwd: string = resolve(".")): Harness => {
  // Through the shim, as a harness starts it: Node with type stripping where it has it.
  const proc = Bun.spawn(["sh", resolve("apps/cli-and-mcp/bin/corvi"), "mcp"], {
    cwd,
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
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolAnswer> =>
    (await request("tools/call", { name, arguments: args })).result as ToolAnswer;
  return {
    proc,
    send,
    until,
    request,
    initialize,
    call,
    nextId: () => nextId++,
    received: () => [...received],
  };
};

/** The pane's environment: the change and the isolated state root, and no server URL, so each
 * call finds the server through its instance record. The development port is one nothing
 * listens on, so a developer's own server is never found instead. */
const paneEnv = (extra: Record<string, string> = {}): Record<string, string | undefined> => {
  // `serverEnv` passes on none of the variables of a pane the suite was started from: no server
  // URL, and no question channel, which adds a tool that only a test asking for it gets.
  const env = serverEnv(tmp, { CORVI_CHANGE_ID: CHANGE_ID, CORVI_PORT: "1" });
  return { ...env, ...extra };
};

/** The isolated server, started by whichever test first needs it, so each test runs alone. */
const ensureServer = async (): Promise<void> => {
  if (server === undefined)
    ({ server, url } = await startTestServer(tmp, { cwd: resolve("."), stderr: "pipe" }));
};

/** End a harness's session: stdin closes, and the process must exit. */
const disconnect = async (client: Harness): Promise<number> => {
  void client.proc.stdin.end();
  return client.proc.exited;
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
  // A second subagent whose prompt is not picked up yet. With its window live
  // (`openLiveSubagentSession`) nothing is lost, so an await on it parks.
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
      window: "live-parked-1",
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

test("initialize and tools/list answer with no server running: nine tools, the change named", async () => {
  // A state root no server has written to: nothing to find, whatever the other tests started.
  const client = connect(paneEnv({ XDG_STATE_HOME: join(tmp, "no-server-state") }));
  try {
    // Sent at once, as a harness does on spawn: the tools are registered before the first read.
    const listId = client.nextId();
    const init = client.initialize();
    client.send({ id: listId, method: "tools/list", params: {} });
    expect(String((await init).result?.instructions)).toContain(`Corvi change ${CHANGE_ID}`);
    const listed = await client.until((message) => message.id === listId);
    const tools = (listed.result?.tools ?? []) as {
      name: string;
      description: string;
      inputSchema: { type: string; properties: Record<string, unknown>; required: string[] };
    }[];
    expect(tools.map((tool) => tool.name)).toEqual([
      "change",
      "workflow",
      "subagent",
      "script",
      "prompt",
      "terminal",
      "browser",
      "setup",
      "feedback",
    ]);
    for (const tool of tools) {
      // A plain object at the top level, which every harness's model API accepts.
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.required).toEqual(["operation"]);
      expect(JSON.stringify(tool.inputSchema)).not.toContain('"anyOf"');
    }
    expect(tools[0]!.description).toContain(CHANGE_ID);
    expect(tools[1]!.description).toContain("call show once to learn it");
    expect(tools[2]!.description).toContain("Await the turn you sent");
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
    await disconnect(client);
  }
});

test("a pane whose workflow delegates elsewhere is offered no subagent tool, nor told to use it", async () => {
  for (const [subagents, offered] of [
    ["corvi", true],
    ["harness", false],
    ["none", false],
  ] as const) {
    const client = connect(
      paneEnv({ XDG_STATE_HOME: join(tmp, "no-server-state"), CORVI_SUBAGENTS: subagents }),
    );
    try {
      const instructions = String((await client.initialize()).result?.instructions);
      expect(instructions.includes("subagent")).toBe(offered);
      const listId = client.nextId();
      client.send({ id: listId, method: "tools/list", params: {} });
      const listed = await client.until((message) => message.id === listId);
      const names = ((listed.result?.tools ?? []) as { name: string }[]).map((tool) => tool.name);
      expect(names.includes("subagent")).toBe(offered);
      expect(names).toContain("workflow");
    } finally {
      await disconnect(client);
    }
  }
  // Only a change's own pane follows a workflow.
  expect(toolGroupsFor({ role: "none" }, { subagents: "none" })).toContain("subagent");
});

test("a call round-trips through the server, and a restarted server is found again", async () => {
  await ensureServer();
  const client = connect(paneEnv());
  try {
    await client.initialize();
    const shown = await client.call("change", { operation: "show" });
    expect(shown.isError).toBe(false);
    expect(shown.content[0]!.text).toContain(`id:      ${CHANGE_ID}`);
    // Text only: a harness sent structured content shows the model that instead of the text.
    expect(shown.structuredContent).toBeUndefined();

    // The server goes away and comes back on another port: the next call finds it.
    await stopTestServer(server, tmp);
    ({ server, url } = await startTestServer(tmp, { cwd: resolve("."), stderr: "pipe" }));
    const listed = await client.call("subagent", { operation: "list" });
    expect(listed.isError).toBe(false);
    expect(listed.content[0]!.text).toContain(SUBAGENT_ID);
  } finally {
    await disconnect(client);
  }
});

test("a call can name another change, and messages use the tools' own names", async () => {
  await ensureServer();
  // A pane of some other change, as the session that created this one would be.
  const client = connect(paneEnv({ CORVI_CHANGE_ID: "ELSEWHERE-1" }));
  try {
    await client.initialize();
    const shown = await client.call("change", { operation: "show", change: CHANGE_ID });
    expect(shown.isError).toBe(false);
    expect(shown.content[0]!.text).toContain(`id:      ${CHANGE_ID}`);
    const listed = await client.call("subagent", { operation: "list", change: CHANGE_ID });
    expect(listed.content[0]!.text).toContain(SUBAGENT_ID);

    const global = await client.call("setup", { operation: "workspace.list", change: CHANGE_ID });
    expect(global.isError).toBe(true);
    expect(global.content[0]!.text).toContain("setup workspace.list does not take change");

    // The prompts this change may send, by the prompt tool: the shipped workflow prompt among them.
    const prompts = await client.call("prompt", { operation: "list", change: CHANGE_ID });
    expect(prompts.isError).toBe(false);
    expect(prompts.content[0]!.text).toContain("builtin:workflow\tFollow the workflow");
    const missing = await client.call("setup", { operation: "harness.profile.show", change: CHANGE_ID });
    expect(missing.content[0]!.text).toContain("setup harness.profile.show needs key:");
  } finally {
    await disconnect(client);
  }

  // No change at all: no pane's, and a directory inside none.
  const unplaced = connect(paneEnv({ CORVI_CHANGE_ID: "" }), tmp);
  try {
    await unplaced.initialize();
    const answer = await unplaced.call("script", { operation: "list" });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("no change given — pass change (the change's id)");
  } finally {
    await disconnect(unplaced);
  }
});

test("the script and prompt tools run one, each into a window of its own, and say where", async () => {
  await ensureServer();
  const scripts = join(tmp, "workspaces", "default", "scripts");
  const prompts = join(tmp, "workspaces", "default", "prompts");
  await mkdir(scripts, { recursive: true });
  await mkdir(prompts, { recursive: true });
  await writeFile(join(scripts, "mcp-echo.script.md"), "---\nlabel: MCP echo\ntarget: new\n---\necho hi\n");
  await writeFile(
    join(prompts, "mcp-note.prompt.md"),
    "---\nlabel: MCP note\ntarget: new\nstart: cat\nsubmit: false\n---\nA note.\n",
  );
  const client = connect(paneEnv());
  try {
    await client.initialize();
    const ran = await client.call("script", { operation: "run", key: "workspace:scripts/mcp-echo" });
    expect(ran.isError).toBe(false);
    expect(ran.content[0]!.text).toStartWith("ran workspace:scripts/mcp-echo in ");
    const sent = await client.call("prompt", { operation: "run", key: "mcp-note" });
    expect(sent.isError).toBe(false);
    expect(sent.content[0]!.text).toStartWith("sent mcp-note to ");
    expect(sent.content[0]!.text).toEndWith(" (not submitted)");
  } finally {
    await disconnect(client);
    await rm(join(scripts, "mcp-echo.script.md"), { force: true });
    await rm(join(prompts, "mcp-note.prompt.md"), { force: true });
  }
});

test("mistakes and refusals are error results naming what went wrong", async () => {
  await ensureServer();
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

    const noOperation = await client.call("prompt", {});
    expect(noOperation.isError).toBe(true);
    expect(noOperation.content[0]!.text).toContain("prompt needs operation: one of list, run");

    // There is no action tool any more, under any name.
    const gone = await client.request("tools/call", { name: "action", arguments: { operation: "list" } });
    // An unknown tool is refused by the protocol (an error, no result), or as an error result.
    expect(gone.error !== undefined || (gone.result as ToolAnswer | undefined)?.isError === true).toBe(true);

    // Null for an absent optional field, as some clients send, is no field at all.
    const result = await client.call("subagent", { operation: "result", id: SUBAGENT_ID, turn: null });
    expect(result.isError).toBe(false);
  } finally {
    await disconnect(client);
  }
});

test("a long call sends progress, a cancelled one stops, and stdin closing ends the process", async () => {
  await ensureServer();
  // The parked subagent is live and never ready, so the await runs until it is cancelled.
  const live = await openLiveSubagentSession(tmp, CHANGE_ID, "parked-1");
  const client = connect(paneEnv({ CORVI_MCP_PROGRESS_MS: "200" }));
  let exited = false;
  try {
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
    const isProgress = (message: Message): boolean =>
      message.method === "notifications/progress" && message.params?.progressToken === "await-1";
    const progress = await client.until(isProgress);
    expect(progress.params?.progress).toBeGreaterThan(0);

    client.send({ method: "notifications/cancelled", params: { requestId: id, reason: "test" } });
    // The server keeps serving after the cancel...
    const after = await client.call("change", { operation: "show" });
    expect(after.isError).toBe(false);
    // ...and the cancelled call is over: no progress for it after several intervals.
    const before = client.received().filter(isProgress).length;
    await Bun.sleep(1_000);
    expect(client.received().filter(isProgress).length).toBe(before);

    exited = true;
    expect(await disconnect(client)).toBe(0);
  } finally {
    if (!exited) await disconnect(client);
    await live.kill();
  }
});

test("an await with waitSeconds 0 answers at once with how each subagent stands", async () => {
  await ensureServer();
  const live = await openLiveSubagentSession(tmp, CHANGE_ID, "parked-1");
  const client = connect(paneEnv());
  try {
    await client.initialize();
    const started = Date.now();
    const answer = await client.call("subagent", { operation: "await", ids: ["parked-1"], waitSeconds: 0 });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(answer.isError).toBe(false);
    expect(answer.content[0]?.text).toMatch(
      /^timeout \(checked now\): nothing settled\. Call subagent \{"operation":"await","ids":\["parked-1"\]\} again to keep waiting \(waitSeconds sets how long, up to 1800\)\.\nparked-1: idle on turn 1 \(sent 2026-01-01T00:00:00\.000Z, (just now|\d+[mhd] ago)\)$/,
    );
    // Past the longest wait is refused, not cut.
    const tooLong = await client.call("subagent", {
      operation: "await",
      ids: ["parked-1"],
      waitSeconds: 1801,
    });
    expect(tooLong.isError).toBe(true);
  } finally {
    await disconnect(client);
    await live.kill();
  }
});

test("workflow step answers the current step as text, its placeholders filled", async () => {
  await ensureServer();
  const client = connect(paneEnv());
  try {
    await client.initialize();
    const attached = await client.call("workflow", { operation: "attach", template: "feature" });
    expect(attached.isError).toBe(false);
    const step = await client.call("workflow", { operation: "step" });
    expect(step.isError).toBe(false);
    expect(step.structuredContent).toBeUndefined();
    const text = step.content[0]!.text;
    expect(text).toStartWith('Current step: "Plan" (plan, agent step)');
    expect(text).toContain(`Read the change's plan (${join(tmp, "changes", CHANGE_ID, "PLAN.md")})`);
    expect(text).not.toContain("{plan}");
    // Only the current step, not the whole workflow.
    expect(text).not.toContain("implement:");

    const finished = await client.call("workflow", { operation: "done" });
    expect(finished.content[0]!.text).toStartWith('Finished "Plan" (plan) → now at "Implement" (implement).');
  } finally {
    await client.call("workflow", { operation: "detach", force: true });
    await disconnect(client);
  }
});

test("a pane whose questions go through Corvi is offered the inbox, and its tool results end with the notice", async () => {
  await ensureServer();
  const client = connect(
    paneEnv({ CORVI_QUESTIONS: "corvi", CORVI_SESSION_ID: "pane-inbox", CORVI_SESSION_INCARNATION: "0" }),
  );
  try {
    await client.initialize();
    const tools = (await client.request("tools/list")).result as { tools: { name: string }[] };
    expect(tools.tools.map((tool) => tool.name)).toContain("inbox");
    const asked = await client.call("inbox", {
      operation: "ask",
      questions: [
        {
          question: "Where are they stored?",
          header: "Storage",
          options: [
            { label: "A file per change", description: "", recommended: true },
            { label: "A database", description: "" },
          ],
        },
      ],
    });
    expect(asked.isError).toBe(false);
    const id = (asked.content[0]!.text.match(/asked question (\d+)/) ?? [])[1];
    expect(id).toBeDefined();
    // Nothing unread yet: no notice.
    expect((await client.call("change", { operation: "show" })).content[0]!.text).not.toContain("Inbox:");

    // The user answers otherwise, on the page.
    const answered = await fetch(`${url}/api/changes/${CHANGE_ID}/questions/answers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answers: [{ id: Number(id), kind: "option", label: "A database" }] }),
    });
    expect(answered.status).toBe(200);

    // The next tool result ends with the notice, naming the tool's own read; the read itself
    // carries none, and once read the notice is gone.
    const shown = (await client.call("change", { operation: "show" })).content[0]!.text;
    expect(shown).toContain(`id:      ${CHANGE_ID}`);
    expect(shown.trimEnd().split("\n").at(-1)).toStartWith(
      "Inbox: 1 unread answer from the user. Read it with",
    );
    const read = (await client.call("inbox", { operation: "read" })).content[0]!.text;
    expect(read).toContain("the user's answer: A database");
    expect(read).not.toContain("Inbox:");
    expect((await client.call("change", { operation: "show" })).content[0]!.text).not.toContain("Inbox:");
  } finally {
    await disconnect(client);
  }
});
