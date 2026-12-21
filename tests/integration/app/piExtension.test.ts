import { expect, test } from "bun:test";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { CORVI_MCP_SERVER } from "@corvi/agents/node";
import { corviClaudePluginDir } from "@corvi/claude-harness/node";
import { corviExtensionDir } from "@corvi/pi-harness/node";
import { SUBAGENT_AWAIT_MAX_WAIT_SECONDS } from "@corvi/contracts/subagents";

import { MCP_TIMEOUT_SECONDS } from "../../../integrations/pi/src/mcp.ts";

/** The extension a generated pi agent directory links to is pi's, in this checkout: the agents
 * package names `integrations/pi/src` by path, so a move on either side is caught here. */
test("the agents' default Corvi extension is pi's extension on disk", async () => {
  expect((await lstat(join(corviExtensionDir(), "index.ts"))).isFile()).toBe(true);
});

/** Every harness registers `corvi mcp` with a tool-call timeout past the longest `subagent await`
 * tool call, so a full wait is answered. The harness packages do not depend on the contracts that
 * name that wait, so the pins live here. */
test("every harness's MCP timeout is past the longest await", async () => {
  // pi: seconds, in its registration.
  expect(MCP_TIMEOUT_SECONDS).toBeGreaterThan(SUBAGENT_AWAIT_MAX_WAIT_SECONDS);
  // Claude Code: the per-server `timeout` in its plugin's .mcp.json, in milliseconds (a hard wall
  // clock: progress does not extend it).
  const claude = JSON.parse(await readFile(join(corviClaudePluginDir(), ".mcp.json"), "utf8")) as {
    mcpServers: Record<string, { timeout: number }>;
  };
  expect(claude.mcpServers[CORVI_MCP_SERVER]!.timeout).toBeGreaterThan(
    SUBAGENT_AWAIT_MAX_WAIT_SECONDS * 1000,
  );
  // agy: the per-server `timeoutSeconds` in its plugin's mcp_config.json.
  const agy = JSON.parse(
    await readFile(
      resolve(import.meta.dir, "../../../integrations/antigravity/plugin/mcp_config.json"),
      "utf8",
    ),
  ) as { mcpServers: Record<string, { timeoutSeconds: number }> };
  expect(agy.mcpServers[CORVI_MCP_SERVER]!.timeoutSeconds).toBeGreaterThan(SUBAGENT_AWAIT_MAX_WAIT_SECONDS);
});
