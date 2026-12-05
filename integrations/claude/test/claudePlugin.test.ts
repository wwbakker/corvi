import { expect, test } from "bun:test";
import { access, readFile, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";

import { CORVI_MCP_SERVER, claudePluginDirs, corviClaudePluginDir } from "@corvi/agents/node";
import { HOOK_EVENTS } from "../src/agent-state.ts";
import { relayBudgetMs } from "../src/node/turn-outbox.ts";

/**
 * Corvi's Claude Code plugin as Claude Code loads it: the folder every pane names in
 * `CLAUDE_CODE_PLUGIN_DIRS` is this checkout's `integrations/claude`, it is a plugin (a manifest
 * and hooks), every hook runs the one shim, and the events it subscribes are exactly the ones the
 * reporter gives a meaning to.
 */
test("the plugin folder is a Claude Code plugin whose hooks are the events the reporter knows", async () => {
  const dir = corviClaudePluginDir();
  expect(dir.endsWith(join("integrations", "claude"))).toBe(true);
  const manifest = JSON.parse(await readFile(join(dir, ".claude-plugin", "plugin.json"), "utf8")) as {
    name?: unknown;
  };
  expect(manifest.name).toBe("corvi");
  const hooks = JSON.parse(await readFile(join(dir, "hooks", "hooks.json"), "utf8")) as {
    hooks: Record<string, { hooks: { type: string; command: string; timeout: number }[] }[]>;
  };
  expect(Object.keys(hooks.hooks).sort()).toEqual([...HOOK_EVENTS].sort());
  for (const [event, groups] of Object.entries(hooks.hooks)) {
    expect(groups.flatMap((group) => group.hooks.map((hook) => hook.command))).toEqual([
      `sh "\${CLAUDE_PLUGIN_ROOT}/bin/hook" ${event}`,
    ]);
  }
  // A stop relays a subagent's turn, retrying for at most its budget before it leaves the turn to
  // the reporter: the hook outlives that budget with room to spare, or Claude would kill it
  // mid-retry.
  const budgetMs = relayBudgetMs({});
  for (const event of ["Stop", "StopFailure"]) {
    const [timeout] = hooks.hooks[event]!.flatMap((group) => group.hooks.map((hook) => hook.timeout));
    expect(timeout! * 1000).toBeGreaterThanOrEqual(budgetMs + 5_000);
  }
  await access(join(dir, "bin", "hook"));
  // Executable as committed, so a direct run works too; the hooks call it through `sh` anyway.
  expect((await stat(join(dir, "bin", "hook"))).mode & 0o111).not.toBe(0);
});

test("a pane names Corvi's plugin first, keeps the user's own folders, and never names it twice", () => {
  const plugin = "/corvi/integrations/claude";
  expect(claudePluginDirs(undefined, plugin)).toBe(plugin);
  expect(claudePluginDirs("", plugin)).toBe(plugin);
  expect(claudePluginDirs(`/mine${delimiter}${plugin}`, plugin)).toBe(`${plugin}${delimiter}/mine`);
});

test("the plugin carries Corvi's MCP server: corvi mcp, from the pane's own PATH", async () => {
  const config = JSON.parse(await readFile(join(corviClaudePluginDir(), ".mcp.json"), "utf8")) as {
    mcpServers: Record<string, { command: string; args: string[]; timeout: number }>;
  };
  expect(config.mcpServers).toEqual({
    [CORVI_MCP_SERVER]: { command: "corvi", args: ["mcp"], timeout: expect.any(Number) },
  });
});
