import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { ensureHost, type HostClient } from "@corvi/terminal-host/node/host-client";
import {
  checkoutsOf,
  runSh,
  startTestServer,
  stopTestServer,
  testTempDir,
  waitFor,
} from "../../../apps/server/test/helpers.ts";

/**
 * The `corvi status` CLI against the real server: run directly, and as an agent runs it inside a
 * terminal, where a bare `corvi` resolves through the PATH the host seeded. They run the CLI
 * (`@corvi/cli-and-mcp`) that the server only names, so they live here, where a change to either
 * selects them. The status endpoint and its presentation are the server's
 * (`apps/server/test/terminalStatus.test.ts`). The server and the terminal host run on Node.
 */
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
const id = "PROJ-STATUS";

const startServer = async (): Promise<void> => {
  ({ server, url } = await startTestServer(tmp));
};

const hostSocket = (): string => join(tmp, "state", "corvi", "host.sock");

const hostClient = async (): Promise<HostClient> =>
  (await ensureHost({ socket: hostSocket(), checkout: process.cwd(), buildId: "dev", runtime: "node" }))
    .client;

/** Open a host window through the window route and return its session id and incarnation. */
const openWindow = async (): Promise<{ sessionId: string; incarnation: number }> => {
  const windows = (await fetch(`${url}/api/changes/${id}/terminal/windows`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "new" }),
  }).then((response) => response.json())) as { id: string; active: boolean }[];
  const sessionId = (windows.find((window) => window.active) ?? windows[windows.length - 1])?.id;
  if (sessionId === undefined) throw new Error("the new window did not appear");
  const session = (await (await hostClient()).list()).find((entry) => entry.id === sessionId);
  if (session === undefined) throw new Error("the new window has no host session");
  return { sessionId, incarnation: session.incarnation };
};

const windowsOf = async (): Promise<
  Record<
    string,
    {
      id: string;
      icon?: string;
      label: string;
      busy: boolean;
      attention: boolean;
      attentionReason?: string;
      state?: string;
    }[]
  >
> => (await fetch(`${url}/api/terminals`).then((response) => response.json())) as never;

beforeAll(async () => {
  tmp = await testTempDir("status");
  await startServer();
  const repo = join(tmp, "repo");
  await runSh(["git", "init", "-b", "main", repo]);
  await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id, checkouts: checkoutsOf([repo]) }),
  });
}, 60_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

test("the corvi status CLI reports from the pty environment and fails without it", async () => {
  const { sessionId, incarnation } = await openWindow();
  const cli = Bun.spawn(
    ["bun", "apps/cli-and-mcp/src/main.ts", "--json", "status", "working", "--name", "pi", "--server", url],
    {
      env: { ...process.env, CORVI_SESSION_ID: sessionId, CORVI_SESSION_INCARNATION: String(incarnation) },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, code] = await Promise.all([new Response(cli.stdout).text(), cli.exited]);
  expect(code).toBe(0);
  expect(JSON.parse(out.trim())).toMatchObject({ ok: true, status: "working" });
  const window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.icon).toBe("agent");
  expect(window?.busy).toBe(true);

  // No session id: a clear failure, not a silent no-op.
  const bare = Bun.spawn(["bun", "apps/cli-and-mcp/src/main.ts", "status", "working", "--server", url], {
    env: { ...process.env, CORVI_SESSION_ID: "", CORVI_SESSION_INCARNATION: "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [err, bareCode] = await Promise.all([new Response(bare.stderr).text(), bare.exited]);
  expect(bareCode).not.toBe(0);
  expect(err).toContain("no Corvi session");
}, 40_000);

test("corvi status says why it waits, and refuses a reason without waiting as a usage error", async () => {
  const { sessionId, incarnation } = await openWindow();
  const run = async (args: readonly string[]): Promise<{ code: number; err: string }> => {
    const cli = Bun.spawn(["bun", "apps/cli-and-mcp/src/main.ts", "status", ...args, "--server", url], {
      env: { ...process.env, CORVI_SESSION_ID: sessionId, CORVI_SESSION_INCARNATION: String(incarnation) },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [err, code] = await Promise.all([new Response(cli.stderr).text(), cli.exited]);
    return { code, err };
  };
  const reasonOf = async (): Promise<string | undefined> =>
    (await windowsOf())[id]?.find((entry) => entry.id === sessionId)?.attentionReason;

  expect((await run(["waiting", "--reason", "input", "--name", "claude"])).code).toBe(0);
  expect(await reasonOf()).toBe("input");
  expect((await run(["waiting", "--reason", "done", "--name", "claude"])).code).toBe(0);
  expect(await reasonOf()).toBe("done");

  // A reason goes with waiting only, and only a known one: the caller's mistake, exit 2.
  const working = await run(["working", "--reason", "input"]);
  expect(working.code).toBe(2);
  expect(working.err).toContain("--reason goes with waiting");
  expect((await run(["clear", "--reason", "done"])).code).toBe(2);
  expect((await run(["waiting", "--reason", "bored"])).code).toBe(2);
  // None of the refused calls reached the server: the window still says done.
  expect(await reasonOf()).toBe("done");
}, 40_000);

test("a reporter inside the pty updates the window and fires the notify edge once", async () => {
  const controller = new AbortController();
  const events: Record<string, unknown>[] = [];
  const stream = fetch(`${url}/api/events`, { signal: controller.signal })
    .then(async (response) => {
      const reader = response.body?.getReader();
      if (reader === undefined) return;
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let at = buffer.indexOf("\n\n");
        while (at !== -1) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const line = block.split("\n").find((entry) => entry.startsWith("data: "));
          if (line !== undefined) {
            try {
              events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
            } catch {
              // a frame this test does not read
            }
          }
          at = buffer.indexOf("\n\n");
        }
      }
    })
    .catch(() => undefined);
  try {
    await waitFor(
      "the server to watch for pages",
      async () =>
        (
          (await fetch(`${url}/api/events/listeners`).then((response) => response.json())) as {
            watching: boolean;
          }
        ).watching === true,
      15_000,
    );
    const { sessionId } = await openWindow();
    const client = await hostClient();
    // The reporter, run inside the pty: a bare `corvi` resolves through the PATH the host seeded,
    // reads the session id and incarnation from the environment, and reaches this server. Exactly
    // as pi's extension invokes it.
    client.write(sessionId, "corvi status working --name pi --session-name 'Fix login'\n");
    await waitFor(
      "the working agent window",
      async () => (await windowsOf())[id]?.find((entry) => entry.id === sessionId)?.label === "Fix login",
      20_000,
    );
    // Let the watcher observe the working state (attention false) before the edge to waiting:
    // it looks by the clock, and nothing says that it has.
    await Bun.sleep(2500);
    client.write(sessionId, "corvi status waiting --name pi --session-name 'Fix login'\n");
    await waitFor(
      "the waiting window",
      async () => (await windowsOf())[id]?.find((entry) => entry.id === sessionId)?.attention === true,
      20_000,
    );
    const notices = (): number => events.filter((event) => event["label"] === "Fix login").length;
    await waitFor("the notice", async () => notices() > 0, 20_000);
    // A repeated waiting is not a new edge: still exactly one notification.
    client.write(sessionId, "corvi status waiting --name pi --session-name 'Fix login'\n");
    await Bun.sleep(3000); // past several looks of the watcher, which would tell it
    expect(events.filter((event) => event["label"] === "Fix login")).toHaveLength(1);
    // Saying it is done is no new edge; a question opening after it is, and says why.
    client.write(sessionId, "corvi status waiting --reason done --name pi --session-name 'Fix login'\n");
    await Bun.sleep(3000); // past several looks of the watcher, which would tell it
    expect(events.filter((event) => event["label"] === "Fix login")).toHaveLength(1);
    client.write(sessionId, "corvi status waiting --reason input --name pi --session-name 'Fix login'\n");
    await waitFor(
      "the needs-input notice",
      async () => events.filter((event) => event["label"] === "Fix login").length === 2,
      20_000,
    );
    expect(events.filter((event) => event["label"] === "Fix login").at(-1)).toMatchObject({
      reason: "input",
    });
  } finally {
    controller.abort();
    await stream;
  }
}, 60_000);

test("a phone that was away is told of the agent that still waits, and not of one that went on", async () => {
  const waiting = await openWindow();
  const wentOn = await openWindow();
  const report = (session: typeof waiting, status: string, name: string): Promise<Response> =>
    fetch(`${url}/api/terminals/status`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...session, status, name: "pi", sessionName: name }),
    });
  const away = new Date().toISOString();
  // Nobody listens: only the event log hears of these.
  for (const [session, name] of [
    [waiting, "Still waits"],
    [wentOn, "Went on"],
  ] as const) {
    expect((await report(session, "working", name)).status).toBe(200);
    expect((await report(session, "waiting", name)).status).toBe(200);
  }
  expect((await report(wentOn, "working", "Went on")).status).toBe(200);

  const controller = new AbortController();
  try {
    const response = await fetch(`${url}/api/notices`, {
      headers: { "last-event-id": away },
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("event: open"))
      text += decoder.decode((await reader.read()).value, { stream: true });
    const told = [...text.matchAll(/event: notify\ndata: (.*)/g)].map(
      ([, data]) => (JSON.parse(data!) as { label: string }).label,
    );
    expect(told).toEqual(["Still waits"]);
  } finally {
    controller.abort();
  }
}, 60_000);
