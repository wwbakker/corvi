/** `corvi mcp`: the tools an agent in a pane is given, over stdin and stdout. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { waitFor } from "@corvi/test-support/wait";
import { type Mcp, mcpIn, olderCorvi } from "../src/cli.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-mcp", {
  before: async (root) => {
    await Bun.write(
      join(root, "changes", "MCP-1", "change.json"),
      JSON.stringify({
        id: "MCP-1",
        branch: "MCP-1",
        title: "For agents",
        state: "Ideation",
        createdAt: "2026-01-01T00:00:00.000Z",
        formatVersion: 3,
        checkouts: [],
      }),
    );
  },
});

const inPane = async (env: Record<string, string>, use: (mcp: Mcp) => Promise<void>): Promise<void> => {
  const mcp = mcpIn(corvi.root(), { env });
  try {
    await use(mcp);
  } finally {
    expect(await mcp.end()).toBe(0);
  }
};
const change = { CORVI_CHANGE_ID: "MCP-1" };
type Tool = {
  name: string;
  description: string;
  inputSchema: { type: string; properties: Record<string, { enum?: string[] }>; required: string[] };
};
const toolsOf = async (mcp: Mcp): Promise<Tool[]> => (await mcp.request("tools/list", {})).result.tools;
const textOf = (result: { content: { text: string }[] }): string =>
  result.content.map(({ text }) => text).join("");

test("the tools are listed before any server is there, and a call says that there is none", async () => {
  await inPane({ ...change, XDG_STATE_HOME: join(corvi.root(), "no-server") }, async (mcp) => {
    const hello = await mcp.initialize();
    expect(hello.result.serverInfo.name).toBe("corvi");
    expect(hello.result.instructions).toContain("MCP-1");
    const tools = await toolsOf(mcp);
    const names = tools.map((tool) => tool.name);
    for (const name of [
      "change",
      "workflow",
      "subagent",
      "script",
      "prompt",
      "terminal",
      "setup",
      "feedback",
    ])
      expect(names).toContain(name);
    expect(names).not.toContain("inbox");
    for (const { inputSchema } of tools) {
      expect(inputSchema.type).toBe("object");
      expect(inputSchema.required).toEqual(["operation"]);
      // What only Corvi's own integrations use is not offered to a model.
      for (const hidden of ["next", "turn"])
        expect(inputSchema.properties.operation?.enum).not.toContain(hidden);
    }
    const answer = await mcp.call("change", { operation: "show" });
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toContain("no Corvi server answered");
  });
});

test("which tools a pane gets depends on whose it is and how it asks and delegates", async () => {
  const namesIn = async (env: Record<string, string>): Promise<string[]> => {
    let names: string[] = [];
    await inPane(env, async (mcp) => {
      await mcp.initialize();
      names = (await toolsOf(mcp)).map((tool) => tool.name);
    });
    return names;
  };
  const [asking, delegating, project] = await Promise.all([
    namesIn({ ...change, CORVI_QUESTIONS: "corvi" }),
    namesIn({ ...change, CORVI_SUBAGENTS: "harness" }),
    namesIn({ CORVI_PROJECT_ID: "shop", CORVI_PROJECT_WORKSPACE: "default" }),
  ]);
  expect(asking).toContain("inbox");
  expect(delegating).not.toContain("subagent");
  expect(project).toContain("project");
  expect(project).toContain("orchestrator");
  expect(project).toContain("script");
  expect(project).toContain("prompt");
  expect(project).not.toContain("workflow");
});

test("a call reaches the server, also one that was restarted on another port", async () => {
  await inPane(change, async (mcp) => {
    await mcp.initialize();
    expect(textOf(await mcp.call("change", { operation: "show" }))).toContain("For agents");
    await corvi.restart();
    const moved = await mcp.call("change", { operation: "phase", phase: "Implementation" });
    expect(moved.isError ?? false).toBe(false);
    expect((await corvi.api.get("/api/changes/MCP-1")).body.state).toBe("Implementation");
  });
});

test("a call can name another change, and makes one", async () => {
  await inPane(change, async (mcp) => {
    await mcp.initialize();
    const made = await mcp.call("change", {
      operation: "create",
      id: "MCP-2",
      title: "Another",
      plan: "# Go",
    });
    expect(made.isError ?? false).toBe(false);
    expect(await corvi.file("changes", "MCP-2", "PLAN.md")).toContain("# Go");
    expect(textOf(await mcp.call("change", { operation: "show", change: "MCP-2" }))).toContain("Another");
    // A model hears that a list is short, in the words of the tool.
    const lines = textOf(await mcp.call("change", { operation: "list", limit: 1 })).split("\n");
    expect(lines).toEqual([
      expect.stringContaining("MCP-2"),
      "left out: 1 over the limit (raise it for more)",
    ]);
    const events = textOf(await mcp.call("setup", { operation: "events.list", limit: 1, everything: true }));
    expect(events).toEndWith(
      "\nleft out: older events (limit gives up to 500, kind and project narrow the list)",
    );
  });
});

test("a mistake is an answer that says what is wrong, not an end", async () => {
  await inPane(change, async (mcp) => {
    await mcp.initialize();
    for (const [name, args, said] of [
      ["prompt", {}, "operation"],
      ["change", { operation: "nothing" }, "operation"],
      ["subagent", { operation: "list", text: "hello" }, "text"],
      ["subagent", { operation: "await", ids: ["a", "b"], turn: 1 }, "turn"],
      ["change", { operation: "show", change: "NOBODY" }, "NOBODY"],
    ] as const) {
      const answer = await mcp.call(name, args);
      expect([name, args, answer.isError]).toEqual([name, args, true]);
      expect(textOf(answer)).toContain(said);
    }
    const gone = await mcp.request("tools/call", { name: "nothing", arguments: {} });
    expect(gone.error !== undefined || gone.result.isError === true).toBe(true);
    // Null for a field that is left out, as some harnesses send it.
    const nulls = await mcp.call("change", { operation: "show", id: null, title: null });
    expect(nulls.isError ?? false).toBe(false);
  });
});

test("a server of another version than the tools is told from a mistake in the call", async () => {
  await using older = olderCorvi("MCP-1");
  await inPane({ ...change, CORVI_URL: older.url }, async (mcp) => {
    await mcp.initialize();
    const answer = await mcp.call("checks", { operation: "await" });
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toContain("another version than these tools");
    expect(textOf(answer)).not.toContain("refused");
  });
});

test("a line that is no message, and a method nobody has, do not end it", async () => {
  await inPane(change, async (mcp) => {
    await mcp.initialize();
    expect((await mcp.request("no/such-method", {})).error).toBeDefined();
    expect((await mcp.request("ping", {})).result).toEqual({});
    expect(await toolsOf(mcp)).not.toHaveLength(0);
  });
});

test("a long call says that it still runs, and stops when it is cancelled", async () => {
  await inPane(
    { CORVI_PROJECT_ID: "shop", CORVI_PROJECT_WORKSPACE: "default", CORVI_MCP_PROGRESS_MS: "100" },
    async (mcp) => {
      await corvi.api.post("/api/projects", { title: "Shop" });
      await mcp.initialize();
      const progress = (): number =>
        mcp.received.filter((message) => message.method === "notifications/progress").length;
      const status = JSON.stringify(await mcp.call("orchestrator", { operation: "status" }));
      const revision = /revision[^0-9a-f]*([0-9a-f]+)/i.exec(status)?.[1] ?? "";
      expect(revision).not.toBe("");
      mcp.line(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 900,
          method: "tools/call",
          params: {
            name: "orchestrator",
            arguments: { operation: "await", since: revision },
            _meta: { progressToken: "mine" },
          },
        }),
      );
      await waitFor("a sign of life", () => Promise.resolve(progress() >= 2));
      mcp.notify("notifications/cancelled", { requestId: 900, reason: "enough" });
      // Answered in order: what follows is served, and nothing is said of the cancelled call any more.
      await mcp.call("feedback", { operation: "list" });
      const after = progress();
      for (let asked = 0; asked < 10; asked++) await mcp.call("feedback", { operation: "list" });
      expect(progress()).toBeLessThanOrEqual(after + 1);
    },
  );
});

test("the server hears that a call was cancelled", async () => {
  let isWaiting = false;
  let isGone = false;
  await using server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: (request) => {
      if (new URL(request.url).pathname === "/api/identity") return Response.json({ changeIds: ["MCP-1"] });
      isWaiting = true;
      request.signal.addEventListener("abort", () => {
        isGone = true;
      });
      return new Promise<Response>(() => {});
    },
  });
  const mcp = mcpIn(corvi.root(), { env: { ...change, CORVI_URL: `http://127.0.0.1:${server.port}` } });
  try {
    await mcp.initialize();
    const params = { name: "subagent", arguments: { operation: "await" } };
    mcp.line(JSON.stringify({ jsonrpc: "2.0", id: 900, method: "tools/call", params }));
    await waitFor("the server to be asked", () => Promise.resolve(isWaiting));
    mcp.notify("notifications/cancelled", { requestId: 900 });
    await waitFor("it to hang up", () => Promise.resolve(isGone));
  } finally {
    await mcp.end();
  }
});
