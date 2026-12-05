import { expect, test } from "bun:test";
import { access, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { CORVI_MCP_SERVER } from "@corvi/agents/node";
import { HOOK_EVENTS } from "../../integrations/antigravity/src/agent-state.ts";
import { relayBudgetMs } from "../../integrations/antigravity/src/node/turn-outbox.ts";

/**
 * Corvi's Antigravity plugin as agy loads it from `~/.gemini/config/plugins/corvi`: a manifest,
 * hooks that run the one shim by a `./` path inside the plugin (agy refuses any other command form
 * for a plugin hook), for exactly the events the reporter gives a meaning to, and Corvi's MCP
 * server.
 */
const dir = join(import.meta.dir, "..", "..", "integrations", "antigravity", "plugin");

test("the plugin's hooks are the events the reporter knows, each running the shim", async () => {
  const manifest = JSON.parse(await readFile(join(dir, "plugin.json"), "utf8")) as {
    name?: unknown;
    version?: unknown;
  };
  expect(manifest.name).toBe("corvi");
  // Without a version agy's validator warns, and `--strict` fails.
  expect(typeof manifest.version).toBe("string");
  const hooks = JSON.parse(await readFile(join(dir, "hooks.json"), "utf8")) as Record<
    string,
    Record<string, { type: string; command: string; timeout?: number }[]>
  >;
  // One named hook, not Claude Code's top-level `hooks` key, which agy loads as a hook named "hooks".
  expect(Object.keys(hooks)).toEqual(["corvi-reporter"]);
  const events = hooks["corvi-reporter"] ?? {};
  expect(Object.keys(events).sort()).toEqual([...HOOK_EVENTS].sort());
  // An empty answer to PreToolUse denies the tool: the plugin must never subscribe to it.
  expect(Object.keys(events)).not.toContain("PreToolUse");
  for (const [event, handlers] of Object.entries(events)) {
    expect(handlers.map((handler) => handler.command)).toEqual([`./bin/hook ${event}`]);
  }
  // A stop relays a subagent's turn, retrying for at most its budget before it leaves the turn to
  // the reporter: the hook outlives that budget with room to spare, or agy would kill it mid-retry.
  const [stop] = events.Stop ?? [];
  expect((stop?.timeout ?? 0) * 1000).toBeGreaterThanOrEqual(relayBudgetMs({}) + 5_000);
  await access(join(dir, "bin", "hook"));
  // agy runs the command itself, so the shim must be executable as committed.
  expect((await stat(join(dir, "bin", "hook"))).mode & 0o111).not.toBe(0);
});

test("the plugin carries Corvi's MCP server: corvi mcp, from the pane's own PATH", async () => {
  const config = JSON.parse(await readFile(join(dir, "mcp_config.json"), "utf8")) as {
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  expect(config.mcpServers).toEqual({ [CORVI_MCP_SERVER]: { command: "corvi", args: ["mcp"] } });
});

// agy's own validator, when agy is installed: it reads the plugin with the loader's rules.
test.skipIf(Bun.which("agy") === null)("agy's validator accepts the plugin strictly", async () => {
  const run = Bun.spawn(["agy", "plugin", "validate", dir, "--strict", "--json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  expect({ code, out: code === 0 ? "" : out, err: code === 0 ? "" : err }).toEqual({
    code: 0,
    out: "",
    err: "",
  });
});
