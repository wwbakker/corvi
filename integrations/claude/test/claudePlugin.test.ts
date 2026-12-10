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
    hooks: Record<
      string,
      { matcher?: string; hooks: { type: string; command: string; timeout: number }[] }[]
    >;
  };
  const { PreToolUse: toolHooks, ...reporterHooks } = hooks.hooks;
  // The hooks that are not the reporter's: Claude's own question tool, sent to Corvi's inbox, and its
  // own subagents, where the change's workflow delegates elsewhere.
  expect(toolHooks).toEqual([
    {
      matcher: "AskUserQuestion",
      hooks: [{ type: "command", command: `sh "\${CLAUDE_PLUGIN_ROOT}/bin/ask-user-question"`, timeout: 10 }],
    },
    {
      matcher: "Agent|Task|Workflow",
      hooks: [{ type: "command", command: `sh "\${CLAUDE_PLUGIN_ROOT}/bin/own-subagents"`, timeout: 10 }],
    },
  ]);
  expect(Object.keys(reporterHooks).sort()).toEqual([...HOOK_EVENTS].sort());
  for (const [event, groups] of Object.entries(reporterHooks)) {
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
  for (const script of ["hook", "ask-user-question", "own-subagents"]) {
    await access(join(dir, "bin", script));
    // Executable as committed, so a direct run works too; the hooks call it through `sh` anyway.
    expect((await stat(join(dir, "bin", script))).mode & 0o111).not.toBe(0);
  }
});

/** What a tool's hook answers in a pane with this environment: its parsed JSON, or nothing. */
const toolHook = async (script: string, tool: string, env: Record<string, string>): Promise<unknown> => {
  const hook = Bun.spawn(["sh", join(corviClaudePluginDir(), "bin", script)], {
    env: { PATH: process.env.PATH ?? "", ...env },
    stdin: new Response(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool })).body!,
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = await new Response(hook.stdout).text();
  expect(await hook.exited).toBe(0);
  return out.trim() === "" ? undefined : JSON.parse(out);
};

const askUserQuestion = (env: Record<string, string>): Promise<unknown> =>
  toolHook("ask-user-question", "AskUserQuestion", env);

test("Claude's own question tool is denied, pointing at the inbox, only where questions go through Corvi", async () => {
  const pane = { CORVI_SESSION_ID: "pane-1", CORVI_QUESTIONS: "corvi" };
  expect(await askUserQuestion(pane)).toEqual({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("corvi inbox ask"),
    },
  });
  // The harness's own way, outside a Corvi pane, and a subagent's pane: the tool runs as usual.
  expect(await askUserQuestion({ CORVI_SESSION_ID: "pane-1" })).toBeUndefined();
  expect(await askUserQuestion({ ...pane, CORVI_QUESTIONS: "harness" })).toBeUndefined();
  expect(await askUserQuestion({ CORVI_QUESTIONS: "corvi" })).toBeUndefined();
  expect(await askUserQuestion({ ...pane, CORVI_SUBAGENT_ID: "sub-1" })).toBeUndefined();
});

test("Claude's own subagents are denied only where the workflow delegates to Corvi's or to none", async () => {
  const ownSubagents = (env: Record<string, string>): Promise<unknown> =>
    toolHook("own-subagents", "Agent", env);
  const denied = (reason: string): unknown => ({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining(reason),
    },
  });
  const pane = { CORVI_SESSION_ID: "pane-1", CORVI_SUBAGENTS: "corvi" };
  expect(await ownSubagents(pane)).toEqual(denied("corvi subagent"));
  expect(await ownSubagents({ ...pane, CORVI_SUBAGENTS: "none" })).toEqual(denied("Do the work yourself"));
  // The harness's own, nothing said, outside a Corvi pane, and a subagent's pane: the tool runs.
  expect(await ownSubagents({ ...pane, CORVI_SUBAGENTS: "harness" })).toBeUndefined();
  expect(await ownSubagents({ CORVI_SESSION_ID: "pane-1" })).toBeUndefined();
  expect(await ownSubagents({ CORVI_SUBAGENTS: "corvi" })).toBeUndefined();
  expect(await ownSubagents({ ...pane, CORVI_SUBAGENT_ID: "sub-1" })).toBeUndefined();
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
