import { expect, test } from "bun:test";
import { access, readFile, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";

import {
  CORVI_MCP_SERVER,
  claudePluginDirs,
  corviClaudePluginDir,
  corviMcpEnvironment,
  opencodeConfigContent,
} from "@corvi/agents/node";
import { HOOK_EVENTS } from "../../integrations/claude/src/agent-state.ts";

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
    hooks: Record<string, { hooks: { type: string; command: string }[] }[]>;
  };
  expect(Object.keys(hooks.hooks).sort()).toEqual([...HOOK_EVENTS].sort());
  for (const [event, groups] of Object.entries(hooks.hooks)) {
    expect(groups.flatMap((group) => group.hooks.map((hook) => hook.command))).toEqual([
      `sh "\${CLAUDE_PLUGIN_ROOT}/bin/hook" ${event}`,
    ]);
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
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  expect(config.mcpServers).toEqual({ [CORVI_MCP_SERVER]: { command: "corvi", args: ["mcp"] } });
});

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
  });
  const merged = JSON.parse(
    opencodeConfigContent(JSON.stringify({ model: "x/y", mcp: { mine: { type: "remote" } } }), environment)!,
  ) as { model: string; mcp: Record<string, unknown> };
  expect(merged.model).toBe("x/y");
  expect(Object.keys(merged.mcp).sort()).toEqual([CORVI_MCP_SERVER, "mine"]);
  // A value that is not a JSON object is the user's, untouched.
  expect(opencodeConfigContent("not json", environment)).toBe("not json");
  expect(opencodeConfigContent("[1]", environment)).toBe("[1]");
});

test("corvi mcp is started with Corvi's variables and the state root, only those that are set", () => {
  expect(
    corviMcpEnvironment({
      CORVI_CHANGE_ID: "PROJ-1",
      CORVI_URL: "",
      XDG_STATE_HOME: "/state",
      HOME: "/home/me",
      PATH: "/bin",
    }),
  ).toEqual({ CORVI_CHANGE_ID: "PROJ-1", XDG_STATE_HOME: "/state" });
});
