import { beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { testTempDir } from "@corvi/test-support/temp";

/** The trials (`trials/`) are programs, used here as their users would be: over TLS, and by many at once. */

const BUILD = fileURLToPath(new URL("../src/build.ts", import.meta.url));
const directory = await testTempDir("server-blood");
const remote = join(directory, "remote");
const serving = join(directory, "serving");

const run = async (
  command: readonly string[],
  input = "",
): Promise<{ readonly code: number; readonly out: string; readonly error: string }> => {
  const child = Bun.spawn([...command], { stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
  const [out, error, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out, error };
};

const build = async (main: string, path: string): Promise<void> => {
  const built = await run([process.execPath, BUILD, "--program", main, path]);
  if (built.code !== 0) throw new Error(built.out + built.error);
};

beforeAll(async () => {
  await build("corvi_trials.remote.main", remote);
  await build("corvi_trials.serving.main", serving);
}, 240_000);

test("the Blood code passes its own checks", async () => {
  const checks = await run([process.execPath, BUILD, "--test"]);
  if (checks.code !== 0) throw new Error(checks.out + checks.error);
  expect(checks.out + checks.error).toMatch(/\bfailed=0\b/);
}, 240_000);

/** A server with a certificate for `localhost` that only `ca` vouches for. */
const secure = (): { readonly port: string; readonly ca: string; readonly stop: () => void } => {
  const [key, ca] = [join(directory, "key.pem"), join(directory, "ca.pem")];
  const made = spawnSync(
    "openssl",
    [
      ...[
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "2",
      ],
      ...["-keyout", key, "-out", ca, "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"],
    ],
    { encoding: "utf8" },
  );
  if (made.status !== 0) throw new Error(made.stderr);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: { key: Bun.file(key), cert: Bun.file(ca) },
    fetch(request, self) {
      const { pathname } = new URL(request.url);
      if (pathname === "/socket")
        return self.upgrade(request) ? undefined : new Response("no", { status: 400 });
      if (pathname === "/large") return new Response("y".repeat(3_000_000));
      if (pathname !== "/events") return new Response(`hello ${request.headers.get("host")}`);
      const encoder = new TextEncoder();
      const events = new ReadableStream<Uint8Array>({
        async start(stream) {
          for (const count of [1, 2, 3]) {
            stream.enqueue(encoder.encode(`event: tick\ndata: ${count} é\n\n`));
            await Bun.sleep(50);
          }
          stream.close();
        },
      });
      return new Response(events, { headers: { "content-type": "text/event-stream" } });
    },
    websocket: { message: (socket, message) => void socket.send(message) },
  });
  return { port: String(server.port), ca, stop: () => void server.stop(true) };
};

test("libcurl carries requests, events and WebSockets over TLS, and refuses who it cannot trust", async () => {
  const { port, ca, stop } = secure();
  try {
    expect((await run([remote, "get", "localhost", port, "/", ca])).out).toBe(
      `200\n21 hello localhost:${port}\n`,
    );
    expect((await run([remote, "get", "localhost", port, "/large", ca])).out).toStartWith("200\n3000000 yyy");
    expect((await run([remote, "events", "localhost", port, "/events", ca])).out).toBe(
      "tick: 1 é\ntick: 2 é\ntick: 3 é\n",
    );
    expect(await run([remote, "socket", "localhost", port, "/socket", ca], "one\nbig\ntwo é\n")).toEqual({
      code: 0,
      out: "one\n1000000 long\ntwo é\nclosed\n",
      error: "",
    });
    // Nobody the system knows vouches for it, or it is another's.
    for (const [host, trusted] of [
      ["localhost", "system"],
      ["127.0.0.1", ca],
    ] as const) {
      const refused = await run([remote, "get", host, port, "/", trusted]);
      expect({ code: refused.code, out: refused.out }).toEqual({ code: 1, out: "" });
      expect(refused.error).toContain("certificate");
    }
    // More than a name would be read as another part of the URL: another host, or another port.
    for (const host of [
      "localhost@127.0.0.1",
      "localhost/x",
      "localhost?x",
      "localhost#x",
      "local host",
      "",
    ]) {
      const refused = await run([remote, "get", host, port, "/", ca]);
      expect({ code: refused.code, out: refused.out }).toEqual({ code: 1, out: "" });
      expect(refused.error).toContain("not a host");
    }
  } finally {
    stop();
  }
}, 30_000);

test("one server has many streams, WebSockets and slow requests at once", async () => {
  const MANY = 100;
  const child = Bun.spawn([serving], { stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  const at = `127.0.0.1:${new TextDecoder().decode((await reader.read()).value).trim()}`;
  const ask = (path: string, options?: RequestInit): Promise<Response> =>
    fetch(`http://${at}${path}`, options);
  const leave = new AbortController();
  try {
    let heard = 0;
    const streams = Array.from({ length: MANY }, async () => {
      const { body, headers } = await ask("/events", { signal: leave.signal });
      expect(headers.get("content-type")).toBe("text/event-stream");
      let text = "";
      const decoder = new TextDecoder();
      void (async () => {
        for await (const chunk of body ?? []) {
          text += decoder.decode(chunk, { stream: true });
          const events = text.split("\n\n");
          text = events.pop() ?? "";
          heard += events.filter((event) => event === "event: said\ndata: hello é").length;
        }
      })().catch(() => undefined);
    });
    await Promise.all(streams);
    const sockets = await Promise.all(
      Array.from({ length: MANY }, () => {
        const socket = new WebSocket(`ws://${at}/socket`);
        return new Promise<WebSocket>((done, fail) => {
          socket.onopen = () => done(socket);
          socket.onerror = () => fail(new Error("no WebSocket"));
        });
      }),
    );
    // Each of these takes a worker 200 ms, and there are 16.
    const slow = Array.from({ length: 48 }, async () => (await ask("/work")).text());
    let isWorking = true;
    const worked = Promise.all(slow).finally(() => (isWorking = false));
    expect(await (await ask("/health")).text()).toBe("ok");
    expect(isWorking).toBe(true);
    const echoed = sockets.map((socket, index) => {
      const sent = `${index} é`.repeat(index < 4 ? 500_000 : 1);
      return new Promise<boolean>((done) => {
        socket.onmessage = ({ data }) => done(data === sent);
        socket.send(sent);
      });
    });
    expect((await Promise.all(echoed)).every(Boolean)).toBe(true);
    for (let i = 0; i < 5; i++)
      expect(await (await ask("/say", { method: "POST", body: "hello é" })).text()).toBe(String(MANY));
    expect(new Set(await worked)).toEqual(new Set(["done"]));
    for (let i = 0; i < 200 && heard < 5 * MANY; i++) await Bun.sleep(10);
    expect(heard).toBe(5 * MANY);
    expect((await ask("/nothing")).status).toBe(404);
    expect((await ask("/say")).status).toBe(405);
    expect((await ask("/socket")).status).toBe(400);
    await Promise.all(
      sockets.map(
        (socket) =>
          new Promise((done) => {
            socket.onclose = done;
            socket.close();
          }),
      ),
    );
    leave.abort();
    child.kill("SIGTERM");
    expect(await child.exited).toBe(0);
  } finally {
    leave.abort();
    child.kill("SIGKILL");
  }
}, 30_000);
