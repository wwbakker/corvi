import { afterEach, expect, test } from "bun:test";

import { EXIT } from "../src/errors.ts";
import { run } from "../src/main.ts";
import { callTool, toolDefinitions } from "../src/mcp/tools.ts";

/**
 * A request that never reaches a server that answers is not a refusal: the CLI exits `noServer`
 * and the tool says it could not reach the server. The server here answers discovery's probe and
 * then drops every other request's connection, as one that goes away mid-call does.
 */
let stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
});

const vanishingServer = (): string => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request, self) => {
      if (new URL(request.url).pathname === "/api/identity") return Response.json({ changeIds: ["c-1"] });
      void self.stop(true);
      return new Promise<Response>(() => {});
    },
  });
  stops.push(() => void server.stop(true));
  return `http://127.0.0.1:${server.port}`;
};

test("the command line exits noServer when the server goes away before it answers", async () => {
  const err: string[] = [];
  const code = await run(
    ["subagent", "list", "--change", "c-1"],
    { out: () => {}, err: (line) => err.push(line) },
    { env: { CORVI_URL: vanishingServer() }, cwd: "/" },
  );
  expect(code).toBe(EXIT.noServer);
  expect(err).toEqual(["the server could not be reached"]);
});

test("the tool says it could not reach the server, not that the call was refused", async () => {
  const subagent = toolDefinitions({ role: "change", changeId: "c-1" }).find(
    (tool) => tool.name === "subagent",
  );
  expect(subagent).toBeDefined();
  const result = await callTool(
    subagent!,
    { operation: "list" },
    { env: { CORVI_URL: vanishingServer(), CORVI_CHANGE_ID: "c-1" }, cwd: "/" },
  );
  expect(result.isError).toBe(true);
  expect(result.text).toBe("subagent list could not reach the server: the server could not be reached");
});
