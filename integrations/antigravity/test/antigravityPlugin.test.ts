import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** The events that `corvi hook` gives a meaning to, and how long it may take, as its own code says. */
const HOOKS = new URL("../../../apps/server-blood/hooks/src/", import.meta.url);
const hooksSource = (name: string): string => readFileSync(new URL(name, HOOKS), "utf8");
const HOOK_EVENTS = [
  ...new RegExp(String.raw`ANTIGRAVITY_EVENTS: [^=]*= \[([^\]]*)\]`)
    .exec(hooksSource("antigravity.blood"))![1]!
    .matchAll(/"(\w+)"/g),
].map(([, name]) => name!);
const BUDGET_MS = Number(
  /BUDGET_MS: u64 = ([\d_]+)/.exec(hooksSource("hook.blood"))![1]!.replaceAll("_", ""),
);

/**
 * Corvi's Antigravity plugin as agy loads it from `~/.gemini/config/plugins/corvi`: a manifest,
 * hooks that run the one shim by a `./` path inside the plugin (agy refuses any other command form
 * for a plugin hook), for exactly the events the reporter gives a meaning to, and Corvi's MCP
 * server.
 */
const dir = join(import.meta.dir, "..", "plugin");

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
  expect((stop?.timeout ?? 0) * 1000).toBeGreaterThanOrEqual(BUDGET_MS + 5_000);
  await access(join(dir, "bin", "hook"));
  // agy runs the command itself, so the shim must be executable as committed.
  expect((await stat(join(dir, "bin", "hook"))).mode & 0o111).not.toBe(0);
});

test("the plugin carries Corvi's MCP server: corvi mcp, from the pane's own PATH", async () => {
  const config = JSON.parse(await readFile(join(dir, "mcp_config.json"), "utf8")) as {
    mcpServers: Record<string, { command: string; args: string[]; timeoutSeconds: number }>;
  };
  expect(config.mcpServers).toEqual({
    corvi: { command: "corvi", args: ["mcp"], timeoutSeconds: expect.any(Number) },
  });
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

test("a call of Corvi's tools may take longer than the longest wait for a subagent, half an hour", async () => {
  const { mcpServers } = (await Bun.file(join(import.meta.dir, "../plugin/mcp_config.json")).json()) as {
    readonly mcpServers: { readonly corvi: { readonly timeoutSeconds: number } };
  };
  expect(mcpServers.corvi.timeoutSeconds).toBeGreaterThan(1800);
});
