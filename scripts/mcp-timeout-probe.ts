/**
 * A stdio MCP server with one slow tool, to check by hand that a harness lets a long MCP tool
 * call finish: every harness registers `corvi mcp` with a tool-call timeout past `subagent
 * await`'s 30 minutes, and only a real call shows the harness honours it.
 *
 * Its tool, `sleep { seconds, progress? }`, answers after `seconds`; with `progress` (and a
 * `progressToken` on the request) it sends `notifications/progress` every 20 s while it sleeps,
 * as `corvi mcp` does. Every event is appended, timestamped, to the file `MCP_PROBE_LOG` names
 * (stderr without it): when a run ends, the log says whether the call was answered, cancelled
 * (`notifications/cancelled`) or hung up on (stdin closed).
 *
 * Register it the way the harness under test registers Corvi, with the timeout under test, and
 * ask for one `sleep` call:
 *
 * - Claude Code: `claude -p --strict-mcp-config --mcp-config probe.json
 *   --allowedTools mcp__probe__sleep "<prompt>"`, with probe.json
 *   `{"mcpServers":{"probe":{"command":"bun","args":["<abs>/scripts/mcp-timeout-probe.ts"],
 *   "env":{"MCP_PROBE_LOG":"<log>"},"timeout":1860000}}}`.
 * - agy: a plugin folder holding `plugin.json` (`{"name":"probe"}`) and `mcp_config.json`
 *   (`{"mcpServers":{"probe":{…,"timeoutSeconds":1860}}}`), linked into
 *   `~/.gemini/config/plugins/`, then `agy --settings '{"permissions":{"allow":
 *   ["mcp(probe_probe/sleep)"]}}' -p "<prompt>"` (`-p` last: it takes the next word as the
 *   prompt). Remove the link afterwards.
 *
 * Results as of 2026-12 are in docs/manual/install.md (the paragraph on tool-call timeouts).
 */
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

type JsonRpcId = string | number;
type JsonRpcMessage = {
  readonly id?: JsonRpcId;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
};

const PROGRESS_EVERY_MS = 20_000;
const startedAt = Date.now();
const logFile = process.env.MCP_PROBE_LOG;

const log = (event: string, detail: Record<string, unknown> = {}): void => {
  const line = `${JSON.stringify({ at: new Date().toISOString(), sinceStartS: Math.round((Date.now() - startedAt) / 1000), event, ...detail })}\n`;
  if (logFile === undefined) process.stderr.write(line);
  else appendFileSync(logFile, line);
};

const send = (message: Record<string, unknown>): void => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
};

const SLEEP_TOOL = {
  name: "sleep",
  description: "Waits the given number of seconds, then answers how long it waited.",
  inputSchema: {
    type: "object",
    properties: {
      seconds: { type: "number", description: "how long to wait, in seconds" },
      progress: { type: "boolean", description: "send a progress notification every 20 s" },
    },
    required: ["seconds"],
  },
} as const;

const pending = new Map<JsonRpcId, () => void>();

const callSleep = (id: JsonRpcId, params: Record<string, unknown>): void => {
  const args = (params.arguments ?? {}) as { seconds?: unknown; progress?: unknown };
  const seconds = typeof args.seconds === "number" && args.seconds >= 0 ? args.seconds : 0;
  const token = (params._meta as { progressToken?: JsonRpcId } | undefined)?.progressToken;
  const withProgress = args.progress === true && token !== undefined;
  log("call", { id, seconds, progressAsked: args.progress === true, progressToken: token ?? null });
  const began = Date.now();
  let sent = 0;
  const ticker = withProgress
    ? setInterval(() => {
        sent += 1;
        send({ method: "notifications/progress", params: { progressToken: token, progress: sent } });
        log("progress", { id, progress: sent });
      }, PROGRESS_EVERY_MS)
    : undefined;
  const timer = setTimeout(() => {
    clearInterval(ticker);
    pending.delete(id);
    const waited = Math.round((Date.now() - began) / 1000);
    log("answered", { id, waitedS: waited });
    send({ id, result: { content: [{ type: "text", text: `slept ${waited} s` }] } });
  }, seconds * 1000);
  pending.set(id, () => {
    clearTimeout(timer);
    clearInterval(ticker);
  });
};

const handle = (message: JsonRpcMessage): void => {
  const { id, method, params = {} } = message;
  if (method === "notifications/cancelled") {
    const requestId = params.requestId as JsonRpcId;
    log("cancelled", { id: requestId, reason: params.reason ?? null });
    pending.get(requestId)?.();
    pending.delete(requestId);
    return;
  }
  // Any other message without an id is a notification, which is never answered.
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      log("initialize", { client: params.clientInfo ?? null, protocol: params.protocolVersion ?? null });
      send({
        id,
        result: {
          protocolVersion: params.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "mcp-timeout-probe", version: "1.0.0" },
        },
      });
      return;
    case "tools/list":
      send({ id, result: { tools: [SLEEP_TOOL] } });
      return;
    case "tools/call":
      if (params.name === SLEEP_TOOL.name) callSleep(id, params);
      else send({ id, error: { code: -32602, message: `unknown tool ${String(params.name)}` } });
      return;
    case "ping":
      send({ id, result: {} });
      return;
    default:
      send({ id, error: { code: -32601, message: `no method ${String(method)}` } });
  }
};

log("started", { pid: process.pid });
createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (line.trim() === "") return;
    try {
      handle(JSON.parse(line) as JsonRpcMessage);
    } catch (error) {
      log("unreadable", { line, error: String(error) });
    }
  })
  .on("close", () => {
    log("stdin closed", { pendingCalls: [...pending.keys()] });
    process.exit(0);
  });
