/**
 * Corvi's MCP server (`corvi mcp`) for pi, registered by this extension behind the pane gate
 * (the pane's role, `./pane-role.ts`), so a pi outside Corvi sees nothing of it. Registered rather
 * than written into the pane's `mcp.json`, so a harness profile's MCP section cannot drop it:
 * working in Corvi depends on it.
 *
 * `direct`: pi's default exposure (`codemode`) hides a server's tools from the model, and these
 * are four small tools used often. The timeout covers the longest `subagent await` (30 minutes,
 * `SUBAGENT_AWAIT_MAX_WAIT_SECONDS`); the server also sends progress, which resets it.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { paneRoleOf } from "./pane-role.ts";

/** The server's name, and so its tools' prefix: `mcp__corvi__subagent`. */
export const MCP_SERVER = "corvi";

/** Seconds: past the 30 minutes a `subagent await` tool call may wait. */
export const MCP_TIMEOUT_SECONDS = 1860;

type McpRegistration = {
  readonly command: string;
  readonly args: string[];
  readonly env: Record<string, string>;
  readonly exposure: "direct";
  readonly timeout: number;
  readonly description: string;
};

/** What `corvi mcp` is started with: Corvi's variables and the state root its server discovery
 * looks in, the ones that are set. pi may start a server with less than its own environment. */
export const mcpEnvironment = (env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        (entry[0].startsWith("CORVI_") || entry[0] === "XDG_STATE_HOME") &&
        entry[1] !== undefined &&
        entry[1] !== "",
    ),
  );

/** What the server is for in this pane: a workspace's feedback orchestrator, or a change
 * (`corvi mcp` reads the same role). Undefined outside a Corvi pane. */
const paneDescription = (env: Record<string, string | undefined>): string | undefined => {
  const pane = paneRoleOf(env);
  if (pane === undefined) return undefined;
  switch (pane.role) {
    case "orchestrator":
      return `Corvi feedback orchestrator of the workspace ${pane.workspace}: the pickup queue, the changes it started, and feedback`;
    case "change":
      return `Corvi change ${pane.changeId}: its record, subagents, actions and configuration`;
    default:
      return pane satisfies never;
  }
};

/** The registration inside a Corvi pane, and none outside. */
export const mcpRegistration = (env: Record<string, string | undefined>): McpRegistration | undefined => {
  const description = paneDescription(env);
  if (description === undefined) return undefined;
  return {
    command: "corvi",
    args: ["mcp"],
    env: mcpEnvironment(env),
    exposure: "direct",
    timeout: MCP_TIMEOUT_SECONDS,
    description,
  };
};

/** Register the server; answers whether this pi could (one without `registerMcpServer` predates
 * pi's MCP support). */
export const registerMcp = (pi: ExtensionAPI, env: Record<string, string | undefined>): boolean => {
  const registration = mcpRegistration(env);
  if (registration === undefined) return true;
  const register = (pi as Partial<Pick<ExtensionAPI, "registerMcpServer">>).registerMcpServer;
  if (typeof register !== "function") return false;
  register.call(pi, MCP_SERVER, registration);
  return true;
};
