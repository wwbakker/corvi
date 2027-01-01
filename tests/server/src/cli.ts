/** The `corvi` command under test, as a shell or an agent's hook runs it, and its MCP server. */
import { budget, waitFor } from "@corvi/test-support/wait";
import { environment } from "./isolation.ts";
import { corvi } from "./under-test.ts";

export type Ran = { readonly code: number; readonly out: string; readonly err: string };

export type RunOptions = {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly input?: string;
};

/** `corvi` finds the server by its record. Without one it tries a port: one nobody listens on, not the
 * usual one, where whoever runs the suite may have a server. */
const PORT = { CORVI_PORT: "1" };

/** Run `corvi` with the folders of the server in `root`, which it finds as it does for a user. */
export const corviIn =
  (root: () => string) =>
  async (args: readonly string[], options: RunOptions = {}): Promise<Ran> => {
    const run = Bun.spawn([corvi, ...args], {
      cwd: options.cwd ?? root(),
      env: environment(root(), { ...PORT, ...options.env }),
      stdin: options.input === undefined ? "ignore" : new Blob([options.input]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);
    return { code, out, err };
  };

/** A Corvi that has one change and the answers that are `known`, and is of before every other address that it is asked for. */
export const olderCorvi = (
  change: string,
  known: Readonly<Record<string, object>> = {},
): AsyncDisposable & { readonly url: string } => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/identity") return Response.json({ changeIds: [change] });
      if (known[pathname] !== undefined) return Response.json(known[pathname]);
      return Response.json({ error: `no such route: ${pathname}` }, { status: 404 });
    },
  });
  return { url: server.url.origin, [Symbol.asyncDispose]: () => server.stop(true) };
};

/* eslint-disable @typescript-eslint/no-explicit-any */
export type McpMessage = {
  readonly id?: number;
  readonly method?: string;
  readonly result?: any;
  readonly error?: { readonly code: number; readonly message: string };
  readonly params?: any;
};
/* eslint-enable @typescript-eslint/no-explicit-any */

export type Mcp = {
  readonly received: readonly McpMessage[];
  /** Send one line as it is: for what is no proper message. */
  readonly line: (text: string) => void;
  readonly notify: (method: string, params?: object) => void;
  readonly request: (method: string, params?: object) => Promise<McpMessage>;
  /** Call a tool; the answer is the result of `tools/call`. */
  readonly call: (name: string, args: object) => Promise<McpMessage["result"]>;
  readonly initialize: () => Promise<McpMessage>;
  /** Close its input, as a harness that ends does, and answer its exit code. */
  readonly end: () => Promise<number>;
};

export const mcpIn = (root: string, options: Omit<RunOptions, "input"> = {}): Mcp => {
  const run = Bun.spawn([corvi, "mcp"], {
    cwd: options.cwd ?? root,
    env: environment(root, { ...PORT, ...options.env }),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const received: McpMessage[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of run.stdout) {
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) if (line.trim() !== "") received.push(JSON.parse(line) as McpMessage);
    }
  })();
  let id = 0;
  const line = (text: string): void => {
    void run.stdin.write(`${text}\n`);
    void run.stdin.flush();
  };
  const notify = (method: string, params?: object): void =>
    line(JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }));
  const request = async (method: string, params?: object): Promise<McpMessage> => {
    const mine = ++id;
    line(JSON.stringify({ jsonrpc: "2.0", id: mine, method, ...(params === undefined ? {} : { params }) }));
    const answer = (): McpMessage | undefined => received.find((message) => message.id === mine);
    await waitFor(`the answer to ${method}`, () => Promise.resolve(answer() !== undefined), budget(20_000));
    return answer() as McpMessage;
  };
  return {
    received,
    line,
    notify,
    request,
    call: async (name, args) => {
      const answer = await request("tools/call", { name, arguments: args });
      if (answer.error !== undefined) throw new Error(`${name}: ${answer.error.message}`);
      return answer.result;
    },
    initialize: async () => {
      const answer = await request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "suite", version: "0" },
      });
      notify("notifications/initialized");
      return answer;
    },
    end: async () => {
      void run.stdin.end();
      return run.exited;
    },
  };
};
