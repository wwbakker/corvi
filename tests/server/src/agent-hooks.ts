/** An agent that runs Corvi's hooks, and a server that notes what they and their reporter tell it. */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { waitFor } from "@corvi/test-support/wait";
import { corvi, hookCommand, placeCorvi } from "./under-test.ts";

export type AgentKind = "claude" | "antigravity";
/** Its input is given, or read `from` a file: a pipe there holds the hook up until somebody writes in it. */
type Hook = { readonly event: string } & ({ readonly input: unknown } | { readonly from: string });

/** The agent is no shell, and runs each hook through one that stays around it: a hook has to look past that. It does
 * what it is told on its input, and ends with it. */
const AGENT = `
const [dir, ...hook] = process.argv.slice(2);
const quoted = hook.map((word) => "'" + word + "'").join(" ");
let count = 0, child;
const run = async ({ event, input, from }) => {
  const file = from ?? dir + "/input-" + count++ + ".json";
  if (from === undefined) await Bun.write(file, JSON.stringify(input));
  const it = Bun.spawn(["sh", "-c", quoted + " " + event + " < '" + file + "'; true"], { stdout: "pipe" });
  const text = await new Response(it.stdout).text();
  await it.exited;
  return text;
};
for await (const line of console) {
  if (line === "") break;
  const order = JSON.parse(line);
  let answer = [];
  if (order.hooks) answer = await Promise.all(order.hooks.map(run));
  else if (order.child) child = Bun.spawn(["sleep", "30"]);
  else { child?.kill(); await child?.exited; }
  console.log(JSON.stringify(answer));
}
child?.kill();
`;

/** What the server heard: a status without the terminal session it is of, or a turn. */
export type Heard = Readonly<Record<string, unknown>>;

export type Agent = {
  readonly pid: number;
  /** Where its server is. */
  readonly url: string;
  readonly state: string;
  /** Runs hooks at once and answers what each printed. */
  readonly hooks: (...all: readonly Hook[]) => Promise<readonly string[]>;
  readonly hook: (event: string, input?: unknown) => Promise<string>;
  /** Starts a child, as a command that the user allowed is, or ends it. */
  readonly startChild: () => Promise<void>;
  readonly endChild: () => Promise<void>;
  readonly end: () => Promise<void>;
  /** The files that hooks and reporter keep for this session. */
  readonly files: () => Promise<readonly string[]>;
  /** The processes of its reporters. */
  readonly reporters: () => Promise<readonly number[]>;
  readonly queued: () => Promise<readonly string[]>;
  readonly log: () => Promise<readonly string[]>;
  readonly statuses: () => readonly Heard[];
  readonly turns: () => readonly Heard[];
  /** Waits until this many statuses came, and answers them all. */
  readonly told: (count: number) => Promise<readonly Heard[]>;
  /** What the server answers from now on: nothing but errors for this many requests of a kind. */
  readonly refuse: (kind: "status" | "turn", count: number, status?: number) => void;
  readonly refused: () => readonly Heard[];
  /** From now on the server takes this long to say who it is. */
  readonly delay: (ms: number) => void;
};

/** What runs on this computer. */
export const processes = async (): Promise<readonly { readonly pid: number; readonly command: string }[]> => {
  const ps = Bun.spawn(["ps", "-Aww", "-o", "pid=,command="], { stdout: "pipe" });
  return (await new Response(ps.stdout).text()).split("\n").flatMap((line) => {
    const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
    return command === undefined ? [] : [{ pid: Number(pid), command }];
  });
};

/** `program` is the `corvi` that its hooks run. */
export const startAgent = async (
  root: string,
  kind: AgentKind,
  name: string,
  env: Readonly<Record<string, string>> = {},
  program = corvi,
): Promise<Agent & AsyncDisposable> => {
  const dir = join(root, name);
  const bin = join(dir, "bin");
  const statuses: Heard[] = [];
  const turns: Heard[] = [];
  const refused: Heard[] = [];
  const refusing = { status: { left: 0, status: 500 }, turn: { left: 0, status: 500 } };
  let delay = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/identity") {
        await Bun.sleep(delay);
        return Response.json({ changeIds: ["C-1"] });
      }
      const which = pathname === "/api/terminals/status" ? "status" : "turn";
      if (which === "turn" && pathname !== "/api/changes/C-1/subagents/reviewer-1/turn")
        return Response.json({ error: `no ${pathname}` }, { status: 404 });
      const body = (await request.json()) as Record<string, unknown>;
      const { sessionId, incarnation, ...status } = body;
      const heard: Heard =
        which === "turn" ? { key: request.headers.get("idempotency-key"), ...body } : { ...status };
      if (which === "status" && (sessionId !== `w-${name}` || incarnation !== 3))
        return Response.json({ error: "another session" }, { status: 409 });
      if (refusing[which].left > 0) {
        refusing[which].left -= 1;
        refused.push(heard);
        return Response.json({ error: "not now" }, { status: refusing[which].status });
      }
      (which === "status" ? statuses : turns).push(heard);
      return Response.json(
        which === "status"
          ? { ok: true }
          : { number: turns.length, role: "subagent", at: "2026-01-02T03:04:05.000Z", body: body.text },
      );
    },
  });
  await placeCorvi(bin, program);
  await writeFile(join(dir, "agent.ts"), AGENT);
  const agent = Bun.spawn(["bun", join(dir, "agent.ts"), dir, ...hookCommand(kind)], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HOME: join(dir, "home"),
      XDG_STATE_HOME: join(dir, "state"),
      CORVI_URL: `http://127.0.0.1:${server.port}`,
      CORVI_SESSION_ID: `w-${name}`,
      CORVI_SESSION_INCARNATION: "3",
      CORVI_CHANGE_ID: "C-1",
      CORVI_LOG: join(dir, "corvi.log"),
      CORVI_STATUS_HEARTBEAT_MS: "0",
      ...env,
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  const answers = agent.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  const order = async (what: unknown): Promise<readonly string[]> => {
    void agent.stdin.write(`${JSON.stringify(what)}\n`);
    void agent.stdin.flush();
    while (!rest.includes("\n")) {
      const { value, done } = await answers.read();
      if (done) throw new Error("the agent ended");
      rest += value;
    }
    const at = rest.indexOf("\n");
    const answer = JSON.parse(rest.slice(0, at)) as readonly string[];
    rest = rest.slice(at + 1);
    return answer;
  };
  const state = join(dir, "state", "corvi", `${kind}-reporter`);
  const end = async (): Promise<void> => {
    void agent.stdin.end();
    await agent.exited;
  };
  const namesIn = (folder: string): Promise<readonly string[]> =>
    readdir(folder).catch((): readonly string[] => []);
  const reporters = async (): Promise<readonly number[]> =>
    (await processes())
      .filter(({ command }) => command.includes("reporter") && command.endsWith(` w-${name} ${agent.pid}`))
      .map(({ pid }) => pid);
  const log = async (): Promise<readonly string[]> =>
    (await readFile(join(dir, "corvi.log"), "utf8").catch(() => ""))
      .split("\n")
      .filter((line) => line !== "");
  return {
    pid: agent.pid,
    url: server.url.origin,
    state,
    hooks: (...hooks) => order({ hooks }),
    hook: async (event, input = {}) => (await order({ hooks: [{ event, input }] }))[0] ?? "",
    startChild: async () => void (await order({ child: true })),
    endChild: async () => void (await order({})),
    end,
    files: async () => (await namesIn(state)).filter((file) => file.startsWith(`w-${name}-`)),
    reporters,
    queued: async () =>
      (await namesIn(join(state, "outbox", "reviewer-1"))).filter((file) => file.endsWith(".json")),
    log,
    statuses: () => statuses,
    turns: () => turns,
    told: async (count) => {
      try {
        await waitFor(`${count} statuses`, () => Promise.resolve(statuses.length >= count));
      } catch (late) {
        // A hook and a reporter say only there what they could not do.
        const said = (await log()).join("\n") || "nothing";
        throw new Error(`${late instanceof Error ? late.message : late}\nCorvi's log says: ${said}`, {
          cause: late,
        });
      }
      return [...statuses];
    },
    refuse: (which, count, status = 500) => {
      refusing[which] = { left: count, status };
    },
    refused: () => refused,
    delay: (ms) => {
      delay = ms;
    },
    [Symbol.asyncDispose]: async () => {
      if (agent.exitCode === null) await end();
      // It clears its files away, and then has nothing to do.
      await waitFor("the reporter to end", async () => (await reporters()).length === 0);
      await server.stop(true);
    },
  };
};
