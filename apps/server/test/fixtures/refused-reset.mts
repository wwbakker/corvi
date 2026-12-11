/**
 * A refused upgrade whose client resets before the refusal is written, run on Node: the runtime the
 * app serves on, and the one where writing to a reset socket fails with `write ECONNRESET`. Under
 * Bun the same write fails silently, so `serve.test.ts` runs this fixture with `node` to see the
 * error its socket handlers must catch.
 *
 * Prints one JSON line, `{ uncaught, ping }`: the errors that reached the process uncaught, and what
 * `/ping` answered afterwards.
 */
import { connect } from "node:net";

import { serve } from "../../src/capabilities/serve.ts";

// The fixture's own deadline: a step that never comes names itself and ends the process, rather
// than leaving a server behind when the test's timeout gives up on it.
let step = "starting";
const deadline = setTimeout(() => {
  console.error(`refused-reset: gave up while ${step}`);
  process.exit(1);
}, 20_000);
const uncaught: string[] = [];
process.on("uncaughtException", (error) => uncaught.push(String(error)));

const routed = Promise.withResolvers<void>();
const reset = Promise.withResolvers<void>();
const bodyRead = Promise.withResolvers<void>();
const server = await serve({
  port: 0,
  routes: {
    "/refused": async () => {
      routed.resolve();
      // Answer once the client has reset, but not once the server has noticed: the write must
      // meet the reset rather than a socket the server already closed.
      await reset.promise;
      const body = new ReadableStream<Uint8Array>({
        pull: (controller) => {
          controller.enqueue(new TextEncoder().encode("no"));
          controller.close();
          bodyRead.resolve();
        },
      });
      return new Response(body, { status: 500 });
    },
    "/ping": () => new Response("pong"),
  },
});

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
step = "waiting for the route";
await routed.promise;
// RST, not a clean FIN.
socket.resetAndDestroy();
reset.resolve();
step = "waiting for the refusal's body to be read";
await bodyRead.promise;
// The refusal is written once its body's read settles, and Node reports the failed write from the
// write's callback, a loop turn later. One turn takes the write there; the `/ping` round trip after
// it, many more, is past its report.
await new Promise((resolve) => setImmediate(resolve));
step = "asking /ping";
const ping = await (await fetch(new URL("/ping", server.url))).text();
clearTimeout(deadline);
server.stop();
// A piped stdout is written asynchronously: exit once the line is out.
process.stdout.write(`${JSON.stringify({ uncaught, ping })}\n`, () => process.exit(0));
