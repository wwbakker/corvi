import { test, expect, beforeAll, afterAll } from "bun:test";
import { connect } from "node:net";
import { Effect } from "effect";
import { serve, type Serving } from "../src/capabilities/serve.ts";
import { runRoute } from "../src/capabilities/effect/run.ts";
import { requestLine, stamped, type AnsweredRequest } from "../src/capabilities/serverLog.ts";

/**
 * The route matching `serve` owns now that Bun's router is gone.
 *
 * Twenty route files depend on the shape this replaced: `:params` handed over raw, one handler
 * per method with a 405 and an `Allow` when the method is the wrong one, most-specific-wins so
 * the page's `/*` fallback never shadows a real route, and streaming bodies in both directions.
 * Bun's router was somebody else's to test; this one is ours, so it is pinned here.
 */
const params = (req: Request): Record<string, string> =>
  (req as Request & { params: Record<string, string> }).params;

let server: Serving;
let url: string;
/** Every request the listener said it answered. */
const answered: AnsweredRequest[] = [];

beforeAll(async () => {
  server = await serve({
    // Port 0: the kernel picks, and serve() reports what it picked.
    port: 0,
    routes: {
      "/static": () => new Response("static"),
      "/one/static": () => new Response("one-static"),
      "/one/:id": {
        GET: (req: Request) => new Response(`get:${params(req).id ?? ""}`),
        POST: () => new Response("posted", { status: 201 }),
      },
      "/one/:id/deep/*": (req: Request) => new Response(`deep:${params(req).id ?? ""}`),
      "/encoded/:name": (req: Request) => new Response(`name:${params(req).name ?? ""}`),
      "/echo": {
        POST: async (req: Request) => new Response(await req.text(), { status: 200 }),
      },
      "/*": () => new Response("fallback"),
    },
    onAnswered: (request) => answered.push(request),
  });
  url = server.url.toString();
});

afterAll(() => server?.stop());

test("the most specific route wins, and the fallback is the last resort", async () => {
  expect(await (await fetch(`${url}static`)).text()).toBe("static");
  // `one/static` (two literal segments) beats `one/:id` (one).
  expect(await (await fetch(`${url}one/static`)).text()).toBe("one-static");
  expect(await (await fetch(`${url}one/abc`)).text()).toBe("get:abc");
  expect(await (await fetch(`${url}nowhere`)).text()).toBe("fallback");
});

test("a method map answers 405 with what was allowed", async () => {
  const response = await fetch(`${url}one/abc`, { method: "DELETE" });
  expect(response.status).toBe(405);
  expect(response.headers.get("allow")).toBe("GET, POST");
  expect((await fetch(`${url}one/abc`, { method: "POST" })).status).toBe(201);
});

test("the listener tells of every answer: its method, its path without the query, its status", async () => {
  const from = answered.length;
  await fetch(`${url}one/abc?token=secret`, { method: "POST" });
  await fetch(`${url}one/abc`, { method: "DELETE" });
  await fetch(`${url}static`);
  expect(answered.slice(from)).toEqual([
    { method: "POST", pathname: "/one/abc", status: 201 },
    { method: "DELETE", pathname: "/one/abc", status: 405 },
    { method: "GET", pathname: "/static", status: 200 },
  ]);
  // The log keeps the ones that may have changed something, and not the agents' status reports.
  expect(answered.slice(from).map(requestLine)).toEqual([
    "POST /one/abc 201",
    "DELETE /one/abc 405",
    undefined,
  ]);
  expect(requestLine({ method: "POST", pathname: "/api/terminals/status", status: 200 })).toBeUndefined();
});

test("every line of the server's output carries the time", () => {
  const at = new Date("2026-12-07T16:41:17.000Z");
  expect(stamped("corvi on http://127.0.0.1:4000/", at)).toBe(
    "[2026-12-07T16:41:17.000Z] corvi on http://127.0.0.1:4000/",
  );
  expect(stamped("request failed:\n    at serve", at)).toBe(
    "[2026-12-07T16:41:17.000Z] request failed:\n[2026-12-07T16:41:17.000Z]     at serve",
  );
});

test("parameters arrive raw, exactly as Bun handed them over", async () => {
  // Not decoded: the terminal route does its own decodeURIComponent, and the file routes pass
  // theirs through basename().
  expect(await (await fetch(`${url}encoded/a%20b`)).text()).toBe("name:a%20b");
});

test("a wildcard matches the rest of the path, and a trailing slash is the same path", async () => {
  expect(await (await fetch(`${url}one/abc/deep/x/y`)).text()).toBe("deep:abc");
  expect(await (await fetch(`${url}one/abc/`)).text()).toBe("get:abc");
});

test("request bodies stream through", async () => {
  const response = await fetch(`${url}echo`, { method: "POST", body: "hello body" });
  expect(await response.text()).toBe("hello body");
});

test("a refused upgrade survives the client resetting before the answer is written", async () => {
  // A route that answers an upgrade request with a plain refusal (the terminal route's shape when
  // a named pane is gone). The client resets while the answer is still coming; writing the
  // refusal to the dead socket must not become an unhandled error that kills the server.
  let routed = false;
  const server = await serve({
    port: 0,
    routes: {
      "/refused": async () => {
        routed = true;
        await Bun.sleep(60);
        return new Response("no", { status: 500 });
      },
      "/ping": () => new Response("pong"),
    },
  });
  try {
    const socket = connect(server.port, "127.0.0.1", () => {
      socket.write(
        [
          "GET /refused HTTP/1.1",
          "Host: 127.0.0.1",
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Version: 13",
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          "",
          "",
        ].join("\r\n"),
      );
    });
    socket.on("error", () => undefined);
    for (let i = 0; i < 50 && !routed; i++) await Bun.sleep(10);
    expect(routed).toBe(true);
    // Reset the connection before the refusal can be written to it (RST, not a clean FIN).
    socket.resetAndDestroy();
    await Bun.sleep(150);
    // The server is still serving.
    const response = await fetch(new URL("/ping", server.url));
    expect(await response.text()).toBe("pong");
  } finally {
    server.stop();
  }
});

test("an upgrade whose handshake never completes calls onAbort", async () => {
  // A client that sends `Upgrade` without valid WebSocket headers: `handleUpgrade` never calls
  // back, so the raw socket's close is the only signal a route gets to clean up what it opened.
  let aborted = false;
  const server = await serve({
    port: 0,
    routes: {
      "/upgrade": (
        req: Request,
        srv: { upgrade: (req: Request, options?: { onAbort?: () => void }) => boolean },
      ) =>
        srv.upgrade(req, {
          onAbort: () => {
            aborted = true;
          },
        })
          ? undefined
          : new Response("no", { status: 400 }),
    },
  });
  try {
    const socket = connect(server.port, "127.0.0.1", () => {
      socket.write(
        [
          "GET /upgrade HTTP/1.1",
          "Host: 127.0.0.1",
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ].join("\r\n"),
      );
    });
    await new Promise<void>((resolve) => {
      socket.on("data", () => resolve());
      socket.on("close", () => resolve());
      socket.on("error", () => resolve());
      setTimeout(resolve, 2000);
    });
    socket.destroy();
    await Bun.sleep(100);
    expect(aborted).toBe(true);
  } finally {
    server.stop();
  }
});

test("a parked route run with the request's signal is interrupted when the client hangs up", async () => {
  // The long polls' wiring end to end: the client's socket closes, `serve` aborts the request's
  // signal, the route runtime interrupts the parked fiber (its finalizer runs), and the rejection
  // that follows is the normal end of an aborted request — no log, no 500 on a gone socket.
  let entered = false;
  let released = false;
  let run: Promise<Response> | undefined;
  const parked = await serve({
    port: 0,
    routes: {
      "/parked": (req: Request) => {
        entered = true;
        run = runRoute(
          Effect.never.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                released = true;
              }),
            ),
          ),
          { signal: req.signal },
        );
        return run;
      },
    },
  });
  const logged: unknown[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };
  try {
    const socket = connect(parked.port, "127.0.0.1", () => {
      socket.write(["GET /parked HTTP/1.1", "Host: 127.0.0.1", "", ""].join("\r\n"));
    });
    socket.on("error", () => {});
    const started = Date.now();
    while (!entered && Date.now() - started < 2_000) await Bun.sleep(10);
    expect(entered).toBe(true);
    socket.destroy();
    const hungUp = Date.now();
    while (!released && Date.now() - hungUp < 2_000) await Bun.sleep(10);
    expect(released).toBe(true);
    // The run's rejection, then a turn of the event loop: by then `serve`'s request chain has
    // taken it to its catch (only promise jobs stand between them).
    await run?.catch(() => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    expect(logged).toEqual([]);
  } finally {
    console.error = originalError;
    parked.stop();
  }
});
