import { expect, test } from "bun:test";

import { changeEnv } from "../../apps/server/src/terminals/server/window-env.ts";

/**
 * A pane's environment carries Corvi's MCP server for opencode as an inline config layer, started
 * with the pane's change, so `opencode` typed into any Corvi pane has Corvi's tools.
 */
test("a pane's environment registers corvi mcp for opencode, with the pane's change", () => {
  const env = changeEnv("PROJ-1", "/changes/PROJ-1");
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as {
    mcp: Record<string, { type: string; command: string[]; environment: Record<string, string> }>;
  };
  expect(config.mcp.corvi).toMatchObject({ type: "local", command: ["corvi", "mcp"] });
  expect(config.mcp.corvi!.environment.CORVI_CHANGE_ID).toBe("PROJ-1");
  // The CLI the server runs is the checkout's, first on the pane's PATH.
  expect(env.PATH!.split(":")[0]!.endsWith("apps/cli-and-mcp/bin")).toBe(true);
});
