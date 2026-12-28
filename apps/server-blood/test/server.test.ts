import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { until } from "@corvi/test-support/wait";
import { build, firstLine } from "./programs.ts";

/** What is the server's own way of working. What clients depend on is in `tests/server`, for any server. */

const directory = await testTempDir("server-blood-server");
const program = join(directory, "corvi-server");
let folders = 0;

type Server = {
  readonly folder: string;
  readonly port: number;
  readonly output: () => string;
  readonly stop: (signal?: NodeJS.Signals) => Promise<number>;
};
const running = new Set<Server>();

const start = async (config: string | undefined, port = "0", folder?: string): Promise<Server> => {
  const at = folder ?? join(directory, `server-${folders++}`);
  await mkdir(join(at, "home"), { recursive: true });
  if (config !== undefined) await writeFile(join(at, "config.json"), config);
  let output = "";
  const child = Bun.spawn([program], {
    cwd: at,
    env: {
      HOME: join(at, "home"),
      PATH: process.env.PATH ?? "",
      CORVI_CONFIG: join(at, "config.json"),
      XDG_STATE_HOME: join(at, "state"),
      XDG_DATA_HOME: join(at, "data"),
      CORVI_PORT: port,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  for (const stream of [child.stdout, child.stderr])
    void (async () => {
      for await (const chunk of stream) output += new TextDecoder().decode(chunk);
    })();
  const address = (): string | undefined => /corvi on http:\/\/127\.0\.0\.1:(\d+)\//.exec(output)?.[1];
  await until(async () => address() !== undefined || child.exitCode !== null, true);
  const server: Server = {
    folder: at,
    port: Number(address() ?? 0),
    output: () => output,
    stop: async (signal = "SIGTERM") => {
      running.delete(server);
      child.kill(signal);
      return child.exited;
    },
  };
  running.add(server);
  return server;
};

beforeAll(() => build("corvi_server.main", program), 240_000);
afterAll(async () => {
  for (const server of running) await server.stop("SIGKILL");
});

const status = async (port: number, host: string, more = ""): Promise<string> =>
  (await firstLine(port, `GET /api/workspaces HTTP/1.1\r\nHost: ${host}\r\n${more}\r\n`)).split(" ")[1] ?? "";

test("it answers to the names of this computer only", async () => {
  const { port, stop } = await start("{}");
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, "localhost"])
    expect([host, await status(port, host)]).toEqual([host, "200"]);
  for (const host of [
    "example.com",
    `example.com:${port}`,
    "127.0.0.1.example.com",
    "localhost.",
    "10.0.0.1",
  ])
    expect([host, await status(port, host)]).toEqual([host, "403"]);
  expect(await status(port, `localhost:${port}`, `Origin: http://localhost:${port}\r\n`)).toBe("200");
  expect(await status(port, `localhost:${port}`, `Origin: http://127.0.0.1:${port}\r\n`)).toBe("403");
  expect(await stop()).toBe(0);
});

test("whatever is sent to any address, it answers the next request and stops well", async () => {
  const server = await start("{}");
  const base = `http://127.0.0.1:${server.port}`;
  const paths = [
    "/",
    "/api",
    "/api/settings",
    "/api/workspaces",
    "/api/event-log",
    "/api/desk",
    "/api/none/%zz",
  ];
  const bodies = [
    "",
    "{",
    "[]",
    "null",
    "1e999",
    '{"a":'.repeat(5_000),
    '"\\ud800"',
    "\u0000",
    "[".repeat(100_000),
  ];
  for (const path of paths)
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
      for (const body of method === "GET" || method === "HEAD" ? [undefined] : bodies) {
        const answer = await fetch(base + path, { method, ...(body === undefined ? {} : { body }) });
        await answer.arrayBuffer();
        expect([method, path, answer.status < 500]).toEqual([method, path, true]);
      }
  for (const query of [
    "kind",
    "limit=-1",
    "limit=%",
    "before=%F0",
    "before=2026-01-01:18446744073709551616",
    "&&==&",
  ])
    expect((await fetch(`${base}/api/event-log?${query}`)).status).toBeLessThan(500);
  expect((await fetch(`${base}/api/notices`, { headers: { "last-event-id": "\u00ff" } })).status).toBe(400);
  for (const id of ["x@y@z", "2026 @", "2026-01-01T00:00:00.000Z a@99999999999999999999"]) {
    const stream = await fetch(`${base}/api/notices`, { headers: { "last-event-id": id } });
    expect(stream.status).toBe(200);
    await stream.body?.cancel();
  }
  expect((await fetch(`${base}/api/workspaces`)).status).toBe(200);
  expect(await readFile(join(server.folder, "config.json"), "utf8")).toContain("migrations");
  expect(await server.stop()).toBe(0);
}, 30_000);

test("it stops at once, also when somebody listens, and leaves no record", async () => {
  const server = await start(undefined);
  const stream = await fetch(`http://127.0.0.1:${server.port}/api/events`);
  const reader = stream.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toStartWith("event: open");
  const before = performance.now();
  expect(await server.stop("SIGINT")).toBe(0);
  expect(performance.now() - before).toBeLessThan(2_000);
  expect((await reader.read()).done).toBe(true);
  expect(
    (await readdir(join(server.folder, "state/corvi"))).filter((name) => name.endsWith(".json")),
  ).toEqual([]);
});

test("a config file that does not read stays as it is, and can be corrected while it runs", async () => {
  const server = await start("{ broken");
  const settings = `http://127.0.0.1:${server.port}/api/settings`;
  expect(server.output()).toContain("cannot be read as a config file");
  const save = (): Promise<Response> => fetch(settings, { method: "PUT", body: "{}" });
  expect((await save()).status).toBe(409);
  const path = join(server.folder, "config.json");
  expect(await readFile(path, "utf8")).toBe("{ broken");
  expect(existsSync(`${path}.bak`)).toBe(false);
  await writeFile(path, '{"planTemplate": "# Mine"}');
  await until(async () => (await (await fetch(settings)).json()).effective.planTemplate, "# Mine");
  expect((await save()).status).toBe(200);
  await server.stop();
}, 20_000);

test("it says why it cannot start", async () => {
  const first = await start("{}");
  const second = await start("{}", String(first.port));
  expect(await second.stop()).toBe(1);
  expect(second.output()).toContain("Corvi cannot start");
  const third = await start("{}", "70000");
  expect(await third.stop()).toBe(1);
  expect(third.output()).toContain("CORVI_PORT=70000");
  expect(await first.stop()).toBe(0);
});
