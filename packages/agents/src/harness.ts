/** Per-harness knowledge: how to start a subagent's session and which id to pin it to.
 *
 * Small and pure, so the one place that differs per harness is data. `pi` pins the session with
 * `--session-id` (exact project session id, created if missing) and takes `--model` /
 * `--thinking`; `opencode` uses `--session` and `--model`, and has no thinking-level flag, so
 * `effort` is ignored there. The window's working directory is the subagent's directory, which is
 * what keys a harness's own session storage. */
import type { SubagentHarness } from "@corvi/contracts/subagents";

/** The effort levels `claude --effort` accepts. Corvi's own vocabulary also has `off` and
 * `minimal`, which Claude Code ignores with a warning of its own, so they are reported on the
 * profile and the flag is left out. */
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export const isClaudeEffort = (effort: string): boolean =>
  (CLAUDE_EFFORTS as readonly string[]).includes(effort);

/** What every opencode Corvi starts runs with: its own private server. opencode (2.x) otherwise
 * attaches to the user's shared background service, which was started elsewhere and so has none
 * of the pane's environment — no `OPENCODE_CONFIG_CONTENT` (Corvi's MCP server) and no `CORVI_*`
 * variables (the reporter and the relay) — or, with the pane's own state directory, fails to
 * start a second service on the same port. */
export const OPENCODE_PANE_FLAGS: readonly string[] = ["--standalone"];

export type HarnessLaunch = {
  readonly command: string;
  readonly args: readonly string[];
};

export type HarnessInput = {
  readonly harness: SubagentHarness;
  readonly sessionId: string;
  readonly label: string;
  readonly model?: string;
  readonly effort?: string;
};

/** The command and arguments that start (or resume) a subagent session. */
export const launchOf = (input: HarnessInput): HarnessLaunch => {
  if (input.harness === "pi") {
    return {
      command: "pi",
      args: [
        "--session-id",
        input.sessionId,
        "--name",
        input.label,
        ...(input.model === undefined ? [] : ["--model", input.model]),
        ...(input.effort === undefined ? [] : ["--thinking", input.effort]),
      ],
    };
  }
  return {
    command: "opencode",
    args: [
      ...OPENCODE_PANE_FLAGS,
      "--session",
      input.sessionId,
      ...(input.model === undefined ? [] : ["--model", input.model]),
      // opencode has no thinking-level flag; `effort` is not passed.
    ],
  };
};
