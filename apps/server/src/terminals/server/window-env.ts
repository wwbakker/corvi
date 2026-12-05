/**
 * Pure and lightweight helpers for host windows: shell/id/path formatting, host-session
 * environment construction, presenter option maps, and closed-pane tombstones.
 */
import {
  CLAUDE_PLUGIN_DIRS_ENV,
  OPENCODE_CONFIG_CONTENT_ENV,
  claudePluginDirs,
  corviMcpEnvironment,
  opencodeConfigContent,
} from "@corvi/agents/node";
import { randomBytes } from "node:crypto";
import { basename, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";

import { env, stateDir } from "@corvi/configuration/node";
import { childEnv } from "../../capabilities/env.ts";
import { changeDir, readChange } from "../../change/server/index.ts";
import type { SessionInfo } from "@corvi/terminals/node/host-connection";
import { closedIds, saveClosed, type WindowRecord } from "./registry.ts";
import type { AgentStatus } from "./status.ts";

/** The shell a new window runs: the user's own, or `/bin/sh` when the server has none. */
export const shell = (): string => process.env.SHELL ?? "/bin/sh";

export const freshId = (): string => `w-${randomBytes(5).toString("hex")}`;

/** The URL path the page opens the terminal socket on. */
export const terminalSocketPath = (id: string): string =>
  `/api/changes/${encodeURIComponent(id)}/terminal/socket`;

const cliBinDir = (): string =>
  join(fileURLToPath(new URL("../../../../../", import.meta.url)), "apps", "cli-and-mcp", "bin");

/** The change's context for a host window: scrubbed env + Corvi vars + checkout CLI on PATH. */
export const changeEnv = (changeId: string, dir: string): Record<string, string> => {
  const child = childEnv(process.env, {
    [env("CHANGE_ID")]: changeId,
    [env("CHANGE_DIR")]: dir,
    [env("LOG")]: join(stateDir(), "log"),
  });
  delete child.TMUX;
  delete child.TMUX_PANE;
  // Corvi's Claude Code plugin, for any `claude` started in this pane (its reporter and Corvi's MCP server).
  child[CLAUDE_PLUGIN_DIRS_ENV] = claudePluginDirs(child[CLAUDE_PLUGIN_DIRS_ENV]);
  const cli = cliBinDir();
  child.PATH = child.PATH === undefined ? cli : `${cli}:${child.PATH}`;
  // Corvi's MCP server (`corvi mcp`), for any `opencode` started in this pane.
  const opencode = opencodeConfigContent(child[OPENCODE_CONFIG_CONTENT_ENV], corviMcpEnvironment(child));
  if (opencode !== undefined) child[OPENCODE_CONFIG_CONTENT_ENV] = opencode;
  return child;
};

export const dirOf = async (changeId: string): Promise<string> => {
  const change = await Effect.runPromise(Effect.catch(readChange(changeId), () => Effect.succeed(null)));
  return change === null ? process.cwd() : changeDir(change);
};

// --- Closed-session tombstones ------------------------------------------------

const closedSessions = new Set<string>();
let closedLoaded = false;

export const loadClosed = (): void => {
  if (closedLoaded) return;
  closedLoaded = true;
  for (const id of closedIds()) closedSessions.add(id);
};

export const markClosed = (sessionId: string): void => {
  loadClosed();
  closedSessions.add(sessionId);
  saveClosed([...closedSessions]);
};

export const isClosedSession = (sessionId: string): boolean => closedSessions.has(sessionId);

export const pruneClosedSessions = (aliveIds: ReadonlySet<string>): void => {
  let pruned = false;
  for (const id of closedSessions) {
    if (aliveIds.has(id)) continue;
    closedSessions.delete(id);
    pruned = true;
  }
  if (pruned) saveClosed([...closedSessions]);
};

// --- Presenter option & location helpers --------------------------------------

export const agentOptions = (status: AgentStatus | undefined): Record<string, string> =>
  status === undefined
    ? {}
    : {
        "@agent_status": status.state,
        ...(status.name ? { "@agent_name": status.name } : {}),
        ...(status.sessionName ? { "@agent_session_name": status.sessionName } : {}),
        ...(status.message ? { "@agent_last_message": status.message } : {}),
      };

export const commandOptions = (
  record: WindowRecord,
  session: SessionInfo | undefined,
): Record<string, string> => {
  if (record.label === undefined) return {};
  return {
    "@corvi_action": record.label,
    "@corvi_notify": record.notify ? "1" : "0",
    ...(session !== undefined && !session.alive ? { "@corvi_exit": String(session.exitCode ?? 0) } : {}),
  };
};

type Outside = "segment" | "path";

const locationOf = (changeDir: string, cwd: string | undefined, outside: Outside): string | undefined => {
  if (cwd === undefined || cwd === "") return undefined;
  const rel = relative(changeDir, cwd);
  if (rel === "") return basename(changeDir);
  if (rel.startsWith("..") || isAbsolute(rel)) return outside === "path" ? cwd : basename(cwd);
  return rel;
};

/** Short display location relative to the change directory. */
export const placeOf = (changeDir: string, cwd: string | undefined): string | undefined =>
  locationOf(changeDir, cwd, "segment");

/** Full location for disambiguation: relative inside the change, absolute outside it. */
export const whereOf = (changeDir: string, cwd: string | undefined): string | undefined =>
  locationOf(changeDir, cwd, "path");
