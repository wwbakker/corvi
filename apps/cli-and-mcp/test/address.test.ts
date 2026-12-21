import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeCorviClient } from "@corvi/client";
import { fetchAt } from "../src/address.ts";

/**
 * A server's address that is a unix socket: what a pane in a container is given, since it cannot
 * reach its worker's loopback. The same requests go over it as over a URL.
 */
const dir = await mkdtemp(join(tmpdir(), "corvi-address-"));
const socket = join(dir, "api.sock");
const seen: { method?: string; url?: string; body: string; type?: string }[] = [];
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
  request.on("end", () => {
    seen.push({
      ...(request.method === undefined ? {} : { method: request.method }),
      ...(request.url === undefined ? {} : { url: request.url }),
      body,
      ...(request.headers["content-type"] === undefined ? {} : { type: request.headers["content-type"] }),
    });
    if (request.url === "/api/nothing") {
      response.statusCode = 204;
      response.end();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.statusCode = request.url === "/api/missing" ? 404 : 200;
    response.end(JSON.stringify({ at: request.url }));
  });
});
await new Promise<void>((resolve) => server.listen(socket, resolve));

afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

test("a request to a unix: address goes over the socket, with its method, headers and body", async () => {
  const request = fetchAt(() => `unix:${socket}`);
  const answer = await request("/api/changes?x=1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ a: 1 }),
  });
  expect(answer.status).toBe(200);
  expect(answer.headers.get("content-type")).toBe("application/json");
  expect(await answer.json()).toEqual({ at: "/api/changes?x=1" });
  expect(seen.at(-1)).toEqual({
    method: "POST",
    url: "/api/changes?x=1",
    body: '{"a":1}',
    type: "application/json",
  });
});

test("a status is the server's own, and one without a body has none", async () => {
  const request = fetchAt(() => `unix:${socket}`);
  expect((await request("/api/missing")).status).toBe(404);
  const empty = await request("/api/nothing", { method: "DELETE" });
  expect(empty.status).toBe(204);
  expect(await empty.text()).toBe("");
});

test("a socket nobody listens on fails the request, and an aborted one is aborted", async () => {
  await expect(fetchAt(() => `unix:${join(dir, "none.sock")}`)("/api/x")).rejects.toThrow();
  await expect(fetchAt(() => `unix:${socket}`)("/api/x", { signal: AbortSignal.abort() })).rejects.toThrow();
});

test("the client speaks to a server through the socket as it does through a URL", async () => {
  const client = makeCorviClient({ baseUrl: "", fetch: fetchAt(() => `unix:${socket}`) });
  await client.terminals.workers().catch(() => undefined);
  expect(seen.at(-1)?.url).toBe("/api/workers");
});
