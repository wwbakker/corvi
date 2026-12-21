import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempBase } from "@corvi/test-support/temp";

import { connect } from "../src/connection.ts";
import { restartedServer, type Candidate } from "../src/discovery.ts";
import { run } from "../src/main.ts";
import { callTool, toolDefinitions } from "../src/mcp/tools.ts";

/**
 * An await outlives a restart of the app, which comes back on another port: the call finds it
 * through the instance records again, and only moves to a server that is certainly the one.
 */
let home: string;
let stops: (() => unknown)[] = [];
const stateHome = process.env.XDG_STATE_HOME;

beforeEach(async () => {
  home = await mkdtemp(join(testTempBase(), "connection-test-"));
  process.env.XDG_STATE_HOME = home;
  await mkdir(join(home, "corvi"), { recursive: true });
});
afterEach(async () => {
  for (const stop of stops) await stop();
  stops = [];
  if (stateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = stateHome;
  await rm(home, { recursive: true, force: true });
});

/** A dev-default port nothing listens on, so a server on this machine's 4000 never answers. */
const ENV = { CORVI_PORT: "1" } as const;

type Fake = { readonly url: string; readonly stop: () => Promise<void>; readonly awaited: Promise<void> };

/** A server that owns `changeIds` and has its record on disk. Its await answers when `settled`, and
 * otherwise parks until the server stops. */
const serve = async (changeIds: readonly string[], settled: boolean): Promise<Fake> => {
  let seen = (): void => {};
  const awaited = new Promise<void>((resolve) => (seen = resolve));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/identity") return Response.json({ changeIds });
      if (pathname.endsWith("/subagents/await")) {
        seen();
        if (!settled) return new Promise<Response>(() => {});
        return Response.json({
          status: "ready",
          outcomes: [{ id: "rev-1", status: "ready", reason: "replied", turn: 1, reply: 2 }],
        });
      }
      if (pathname.endsWith("/result"))
        return Response.json({
          number: 2,
          role: "subagent",
          at: "2026-12-19T00:00:00.000Z",
          body: "Looks good.",
          inReplyTo: 1,
        });
      return Response.json({ error: "not here" }, { status: 404 });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  const record = join(home, "corvi", `corvi-app-${server.port}.json`);
  await writeFile(
    record,
    JSON.stringify({ url, port: server.port, pid: process.pid, startedAt: "2026-12-19T00:00:00.000Z" }),
  );
  const stop = async (): Promise<void> => {
    await rm(record, { force: true });
    await server.stop(true);
  };
  stops.push(stop);
  return { url, stop, awaited };
};

const REPLIED = "ready rev-1 (replied turn 1, reply 2)\nLooks good.";

test("on the command line, an await goes on at the app's new port and prints the reply", async () => {
  const before = await serve(["c-1"], false);
  const out: string[] = [];
  const err: string[] = [];
  const running = run(
    ["subagent", "await", "rev-1", "--turn", "1", "--wait-seconds", "20", "--change", "c-1"],
    { out: (line) => out.push(line), err: (line) => err.push(line) },
    { env: ENV, cwd: "/" },
  );
  await before.awaited;
  await before.stop();
  await serve(["c-1"], true);
  expect(await running).toBe(0);
  expect(err).toEqual([]);
  expect(out).toEqual([REPLIED]);
});

test("as a tool, an await goes on at the app's new port and answers with the reply", async () => {
  const before = await serve(["c-1"], false);
  const subagent = toolDefinitions({ role: "change", changeId: "c-1" }).find(
    (tool) => tool.name === "subagent",
  );
  const running = callTool(
    subagent!,
    { operation: "await", ids: ["rev-1"], turn: 1, waitSeconds: 20 },
    { env: { ...ENV, CORVI_CHANGE_ID: "c-1" }, cwd: "/" },
  );
  await before.awaited;
  await before.stop();
  await serve(["c-1"], true);
  expect(await running).toEqual({ isError: false, text: REPLIED });
});

test("an address the caller named is kept, though another server owns the change", async () => {
  const named = await serve(["c-1"], true);
  const { client, rediscover } = await connect({ env: { ...ENV, CORVI_URL: named.url }, changeId: "c-1" });
  await named.stop();
  await serve(["c-1"], true);
  await rediscover();
  expect(await client.server.identity().catch(() => "unreachable")).toBe("unreachable");
});

test("a named address that was down at first is a place to move to once it answers", async () => {
  const named = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const port = named.port!;
  await named.stop(true);
  const found = await serve(["c-1"], true);
  const { client, rediscover } = await connect({
    env: { ...ENV, CORVI_URL: `http://127.0.0.1:${port}` },
    changeId: "c-1",
  });
  await found.stop();
  // It comes back with no record on disk: only its name leads there.
  const back = Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch: () => Response.json({ changeIds: ["c-1"] }),
  });
  stops.push(() => back.stop(true));
  await rediscover();
  expect((await client.server.identity()).changeIds).toEqual(["c-1"]);
});

const candidate = (url: string, priority: number): Candidate => ({ url, source: url, priority });
const RECORD = 2;
const DEV_DEFAULT = 3;
const A = candidate("http://a", RECORD);
const B = candidate("http://b", RECORD);
const DEV = candidate("http://dev", DEV_DEFAULT);

const found = async (
  candidates: readonly Candidate[],
  knows: Readonly<Record<string, readonly string[]>>,
  changeId?: string,
): Promise<string | undefined> =>
  (
    await restartedServer({
      candidates,
      ...(changeId === undefined ? {} : { changeId }),
      probe: async ({ url }) => {
        const ids = knows[url];
        if (ids === undefined) throw new Error("no answer");
        return ids;
      },
    })
  )?.url;

test("a call for a change moves only to the one server that owns it", async () => {
  expect(await found([A, B, DEV], { "http://a": ["other"], "http://b": ["c-1"] }, "c-1")).toBe("http://b");
  expect(await found([A, DEV], { "http://dev": ["c-1"] }, "c-1")).toBe("http://dev");
  // The only server that answers does not know the change: the app may still be starting.
  expect(await found([A, DEV], { "http://dev": ["other"] }, "c-1")).toBeUndefined();
  expect(await found([A, B], { "http://a": ["c-1"], "http://b": ["c-1"] }, "c-1")).toBeUndefined();
  expect(await found([A, B], {}, "c-1")).toBeUndefined();
});

test("a call for no change moves only to the one server that answers, not the dev default", async () => {
  expect(await found([A, B, DEV], { "http://a": [], "http://dev": [] })).toBe("http://a");
  expect(await found([A, B], { "http://a": [], "http://b": [] })).toBeUndefined();
  expect(await found([DEV], { "http://dev": [] })).toBeUndefined();
});
