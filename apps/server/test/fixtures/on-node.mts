/**
 * What the fixtures run on Node share. Node is the runtime the app serves on, and the one where a
 * failure on a socket nobody listens to is raised: under Bun, which runs the tests, a write to a
 * reset socket fails silently. So a test of a socket's error path runs its server in a fixture.
 *
 * A fixture prints one JSON line, `{ uncaught, ping }`: the errors that reached the process
 * uncaught, and what `/ping` answered afterwards.
 */
import { connect, type Socket } from "node:net";

import type { Serving } from "../../src/capabilities/serve.ts";

/** Runs a fixture's scenario on the server it starts, which answers `/ping`, and reports. `step` names
 * what the scenario waits for: one that never comes ends the process naming it, rather than leaving
 * a server behind when the test's timeout gives up on it. */
export const onNode = async (
  name: string,
  scenario: (step: (what: string) => void) => Promise<Serving>,
): Promise<void> => {
  let step = "starting";
  const deadline = setTimeout(() => {
    console.error(`${name}: gave up while ${step}`);
    process.exit(1);
  }, 20_000);
  const uncaught: string[] = [];
  process.on("uncaughtException", (error) => uncaught.push(String(error)));
  const server = await scenario((what) => {
    step = what;
  });
  // Node reports a failed write from the write's callback, a loop turn later. One turn takes the
  // write there; the `/ping` round trip after it, many more, is past its report.
  await new Promise((resolve) => setImmediate(resolve));
  step = "asking /ping";
  const ping = await (await fetch(new URL("/ping", server.url))).text();
  clearTimeout(deadline);
  server.stop();
  // A piped stdout is written asynchronously: exit once the line is out.
  process.stdout.write(`${JSON.stringify({ uncaught, ping })}\n`, () => process.exit(0));
};

/** A raw client that asks `path` for a WebSocket. Without a `key` the handshake is a bad one. */
export const askForSocket = (port: number, path: string, options: { readonly key: boolean }): Socket => {
  const socket = connect(port, "127.0.0.1", () => {
    socket.write(
      [
        `GET ${path} HTTP/1.1`,
        "Host: 127.0.0.1",
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        ...(options.key ? ["Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="] : []),
        "",
        "",
      ].join("\r\n"),
    );
  });
  socket.on("error", () => undefined);
  return socket;
};
