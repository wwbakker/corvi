/** The config layer a pane gives opencode: Corvi's MCP server over the user's own config, its
 * question tool and the model. That every pane gets it is the server's `paneEnv.test.ts`. */
import { expect, test } from "bun:test";
import { CORVI_MCP_SERVER } from "@corvi/agents/node";
import { SUBAGENT_AWAIT_MAX_WAIT_SECONDS } from "@corvi/contracts/subagents";

import { CORVI_MCP_TIMEOUT_MS, opencodeConfigContent, opencodeModelEnvironment } from "../src/node/config.ts";

test("a pane's opencode config layer adds Corvi's MCP server and keeps the user's own", () => {
  const environment = { CORVI_CHANGE_ID: "PROJ-1" };
  const fresh = JSON.parse(opencodeConfigContent(undefined, environment)!) as {
    mcp: Record<string, unknown>;
  };
  expect(fresh.mcp[CORVI_MCP_SERVER]).toEqual({
    type: "local",
    command: ["corvi", "mcp"],
    environment,
    enabled: true,
    timeout: CORVI_MCP_TIMEOUT_MS,
    codemode: false,
  });
  // Past the longest await: opencode does not extend a call on progress.
  expect(CORVI_MCP_TIMEOUT_MS).toBeGreaterThan(SUBAGENT_AWAIT_MAX_WAIT_SECONDS * 1000);
  const merged = JSON.parse(
    opencodeConfigContent(JSON.stringify({ model: "x/y", mcp: { mine: { type: "remote" } } }), environment)!,
  ) as { model: string; mcp: Record<string, unknown> };
  expect(merged.model).toBe("x/y");
  expect(Object.keys(merged.mcp).sort()).toEqual([CORVI_MCP_SERVER, "mine"]);
  // A value that is not a JSON object is the user's, untouched.
  expect(opencodeConfigContent("not json", environment)).toBe("not json");
  expect(opencodeConfigContent("[1]", environment)).toBe("[1]");
  // An mcp section that is not an object is replaced, not spread.
  const fromArray = JSON.parse(opencodeConfigContent(JSON.stringify({ mcp: [] }), environment)!) as {
    mcp: Record<string, unknown>;
  };
  expect(Object.keys(fromArray.mcp)).toEqual([CORVI_MCP_SERVER]);
});

test("opencode loses its own question tool where questions go through Corvi, except in a subagent", () => {
  const permissionOf = (existing: unknown, environment: Record<string, string>): unknown =>
    (JSON.parse(opencodeConfigContent(JSON.stringify(existing), environment)!) as { permission?: unknown })
      .permission;
  const corvi = { CORVI_QUESTIONS: "corvi" };
  expect(permissionOf({}, corvi)).toEqual({ question: "deny" });
  expect(permissionOf({ permission: { bash: "ask", question: "allow" } }, corvi)).toEqual({
    bash: "ask",
    question: "deny",
  });
  expect(permissionOf({ permission: "ask" }, corvi)).toEqual({ "*": "ask", question: "deny" });
  expect(permissionOf({}, {})).toBeUndefined();
  expect(permissionOf({}, { ...corvi, CORVI_SUBAGENT_ID: "sub-1" })).toBeUndefined();
});

test("an opencode window's model joins the config layer it already had", () => {
  expect(opencodeModelEnvironment(undefined, "zai/glm-5.3")).toEqual({
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: "zai/glm-5.3" }),
  });
  const own = opencodeModelEnvironment(JSON.stringify({ theme: "x", model: "a/b" }), "zai/glm-5.3");
  expect(JSON.parse(own.OPENCODE_CONFIG_CONTENT!)).toEqual({ theme: "x", model: "zai/glm-5.3" });
  // A value that is not a JSON object is the user's, untouched.
  expect(opencodeModelEnvironment("not json", "zai/glm-5.3")).toEqual({});
});
