import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { access, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempDir } from "@corvi/test-support/temp";

const PLUGIN = join(import.meta.dir, "..");
/** The events that `corvi hook` gives a meaning to, and how long it may take, as its own code says. */
const HOOKS = new URL("../../../apps/server/hooks/src/", import.meta.url);
const hooksSource = (name: string): string => readFileSync(new URL(name, HOOKS), "utf8");
const HOOK_EVENTS = [
  ...new RegExp(String.raw`CLAUDE_EVENTS: [^=]*= \[([^\]]*)\]`)
    .exec(hooksSource("claude.blood"))![1]!
    .matchAll(/"(\w+)"/g),
].map(([, name]) => name!);
const BUDGET_MS = Number(
  /BUDGET_MS: u64 = ([\d_]+)/.exec(hooksSource("hook.blood"))![1]!.replaceAll("_", ""),
);

/**
 * Corvi's Claude Code plugin as Claude Code loads it: the folder every pane names in
 * `CLAUDE_CODE_PLUGIN_DIRS` is this checkout's `integrations/claude`, it is a plugin (a manifest
 * and hooks), every hook runs the one shim, and the events it subscribes are exactly the ones the
 * reporter gives a meaning to.
 */
test("the plugin folder is a Claude Code plugin whose hooks are the events the reporter knows", async () => {
  const dir = PLUGIN;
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
      // It readies the shell of the Bash tool, beside the reporter.
      ...(event === "SessionStart" ? [`sh "\${CLAUDE_PLUGIN_ROOT}/bin/shell-env"`] : []),
    ]);
  }
  // A stop relays a subagent's turn, retrying for at most its budget before it leaves the turn to
  // the reporter: the hook outlives that budget with room to spare, or Claude would kill it
  // mid-retry.

  for (const event of ["Stop", "StopFailure"]) {
    const [timeout] = hooks.hooks[event]!.flatMap((group) => group.hooks.map((hook) => hook.timeout));
    expect(timeout! * 1000).toBeGreaterThanOrEqual(BUDGET_MS + 5_000);
  }
  for (const script of ["hook", "ask-user-question", "own-subagents", "shell-env"]) {
    await access(join(dir, "bin", script));
    // Executable as committed, so a direct run works too; the hooks call it through `sh` anyway.
    expect((await stat(join(dir, "bin", script))).mode & 0o111).not.toBe(0);
  }
});

/** What a tool's hook answers in a pane with this environment: its parsed JSON, or nothing. */
const toolHook = async (script: string, tool: string, env: Record<string, string>): Promise<unknown> => {
  const hook = Bun.spawn(["sh", join(PLUGIN, "bin", script)], {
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

/** What `shell-env` leaves in the file that Claude Code runs before each command, in a pane with this environment. */
const shellEnv = async (folder: string, env: Record<string, string>): Promise<string> => {
  const file = join(folder, "claude-env");
  await writeFile(file, "export OF_ANOTHER_HOOK=1\n");
  const hook = Bun.spawn(["sh", join(PLUGIN, "bin", "shell-env")], {
    env: { PATH: process.env.PATH ?? "", CLAUDE_ENV_FILE: file, ...env },
    stdin: "ignore",
  });
  expect(await hook.exited).toBe(0);
  return readFile(file, "utf8");
};

for (const shell of ["bash", "zsh"]) {
  // `ls` is an alias of what reads its stdin, as eza does without a path, and the stdin stays open, as it
  // does under Claude Code for a command with a heredoc.
  test.skipIf(Bun.which(shell) === null)(
    `in ${shell} a command of the agent waits for no input, and its ls is the real one`,
    async () => {
      const folder = await testTempDir("shell-env");
      try {
        const code = await shellEnv(folder, { CORVI_SESSION_ID: "pane-1", CORVI_SUBAGENT_ID: "sub-1" });
        const command = "ls; cat; echo $OF_ANOTHER_HOOK; cat <<E\nheredoc\nE";
        const run = Bun.spawn(
          [
            shell,
            "-c",
            `${shell === "bash" ? "shopt -s expand_aliases" : ":"}\nalias ls=cat\n${code}\neval "$COMMAND"`,
          ],
          {
            cwd: folder,
            // zsh would find your own `.zshenv` without a HOME.
            env: { PATH: process.env.PATH ?? "", HOME: folder, COMMAND: command },
            stdin: "pipe",
            stdout: "pipe",
            // One that hangs is ended, and then has no exit code of its own.
            timeout: 20_000,
          },
        );
        const out = await new Response(run.stdout).text();
        await run.exited;
        expect([run.exitCode, out]).toEqual([0, "claude-env\n1\nheredoc\n"]);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
    45_000,
  );
}

test("the shell of a Claude outside a Corvi pane stays as it is", async () => {
  const folder = await testTempDir("shell-env");
  try {
    expect(await shellEnv(folder, {})).toBe("export OF_ANOTHER_HOOK=1\n");
    // A Claude Code that names no file: nothing to do, and no error.
    expect(await shellEnv(folder, { CORVI_SESSION_ID: "pane-1", CLAUDE_ENV_FILE: "" })).toBe(
      "export OF_ANOTHER_HOOK=1\n",
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the plugin carries Corvi's MCP server: corvi mcp, from the pane's own PATH", async () => {
  const config = JSON.parse(await readFile(join(PLUGIN, ".mcp.json"), "utf8")) as {
    mcpServers: Record<string, { command: string; args: string[]; timeout: number }>;
  };
  expect(config.mcpServers).toEqual({
    corvi: { command: "corvi", args: ["mcp"], timeout: expect.any(Number) },
  });
});

test("a call of Corvi's tools may take longer than the longest wait for a subagent, half an hour", async () => {
  const { mcpServers } = (await Bun.file(join(import.meta.dir, "../.mcp.json")).json()) as {
    readonly mcpServers: { readonly corvi: { readonly timeout: number } };
  };
  expect(mcpServers.corvi.timeout).toBeGreaterThan(1_800_000);
});
