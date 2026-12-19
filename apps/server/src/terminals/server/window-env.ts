/**
 * Pure and lightweight helpers for host windows: shell/id/path formatting, host-session
 * environment construction, presenter option maps, and closed-pane tombstones.
 */
import { HARNESSES } from "../../harnesses/registry.ts";
import { corviMcpEnvironment } from "@corvi/agents/node";
import type { PaneContext } from "@corvi/agents/harnesses";
import { keepsOwnSubagents, subagentsOfPane } from "@corvi/contracts/change-workflow";
import { paneRoleVariables } from "@corvi/contracts/pane-role";
import { randomBytes } from "node:crypto";
import { basename, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";

import { env, stateDir, workspacesDataDir } from "@corvi/configuration/node";
import { childEnv } from "../../capabilities/env.ts";
import { changeDir, readChange } from "../../change/server/index.ts";
import type { SessionInfo } from "@corvi/terminals/node/host-connection";
import type { TerminalOwner } from "./owner.ts";
import { closedIds, saveClosed, type WindowRecord } from "./registry.ts";
import type { AgentStatus } from "./status.ts";

/** The variable that names a pane's Corvi skills folder, which a launch sets
 * (`harnesses/server/env.ts`) and every harness's pane environment reads (`PaneContext.skillsDir`). */
export const SKILLS_DIR_VARIABLE = env("SKILLS_DIR");

/** The shell a new window runs: the user's own, or `/bin/sh` when the server has none. */
export const shell = (): string => process.env.SHELL ?? "/bin/sh";

export const freshId = (): string => `w-${randomBytes(5).toString("hex")}`;

/** The URL path the page opens the terminal socket on. */
export const terminalSocketPath = (id: string): string =>
  `/api/changes/${encodeURIComponent(id)}/terminal/socket`;

const cliBinDir = (): string =>
  join(fileURLToPath(new URL("../../../../../", import.meta.url)), "apps", "cli-and-mcp", "bin");

/** The variables that say whose pane this is: the owner's pane role (`@corvi/contracts/pane-role`,
 * which the CLI, the MCP server and the pi extension read back), and for a change agent's pane
 * also where the change lives. */
const ownerVariables = (owner: TerminalOwner, dir: string): Record<string, string> => {
  switch (owner.role) {
    case "change":
      return { ...paneRoleVariables(owner), [env("CHANGE_DIR")]: dir };
    case "orchestrator":
      return { ...paneRoleVariables(owner) };
    default:
      return owner satisfies never;
  }
};

/** The owner's context for a host window: scrubbed env + Corvi vars + checkout CLI on PATH. */
export const paneEnv = (
  owner: TerminalOwner,
  dir: string,
  /** The window's own variables, over everything else. Given here rather than merged afterwards,
   * so the ones Corvi's MCP server reads reach a harness's own copy of its environment too. */
  own: Readonly<Record<string, string>> = {},
): Record<string, string> => {
  const child = {
    ...childEnv(process.env, {
      ...ownerVariables(owner, dir),
      [env("LOG")]: join(stateDir(), "log"),
    }),
    ...own,
  };
  delete child.TMUX;
  delete child.TMUX_PANE;
  const cli = cliBinDir();
  child.PATH = child.PATH === undefined ? cli : `${cli}:${child.PATH}`;
  // Every harness's pane variables, for any of its programs started in this pane (Corvi's
  // extension, its MCP server, what the pane draws), whether Corvi starts it or the user does.
  const skillsDir = child[SKILLS_DIR_VARIABLE];
  const pane: PaneContext = {
    ownSubagents: keepsOwnSubagents(subagentsOfPane(child)),
    mcpEnvironment: corviMcpEnvironment(child),
    ...(skillsDir === undefined || skillsDir === "" ? {} : { skillsDir }),
  };
  for (const harness of HARNESSES.all) {
    for (const [name, value] of Object.entries(harness.paneEnvironment(child, pane))) {
      if (value === undefined) delete child[name];
      else child[name] = value;
    }
  }
  return child;
};

/** Where a workspace's orchestrator runs: a directory of its own beside the workspace's other
 * data, so its harness keeps one conversation there and no change's files are under it. */
export const orchestratorDirectory = (workspace: string): string =>
  join(workspacesDataDir(), workspace, "orchestrator");

/** The directory an owner's windows are described against: the change's own, or the
 * orchestrator's. */
export const dirOf = async (owner: TerminalOwner): Promise<string> => {
  switch (owner.role) {
    case "orchestrator":
      return orchestratorDirectory(owner.workspace);
    case "change": {
      const change = await Effect.runPromise(
        Effect.catch(readChange(owner.changeId), () => Effect.succeed(null)),
      );
      return change === null ? process.cwd() : changeDir(change);
    }
    default:
      return owner satisfies never;
  }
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

/** Whether Corvi was asked to close this session, so its end is no failure. Known for as long as the
 * terminal host lists the session, dead or alive. */
export const isClosedSession = (sessionId: string): boolean => {
  loadClosed();
  return closedSessions.has(sessionId);
};

/** Forget the closed sessions the terminal host no longer lists. */
export const pruneClosedSessions = (listedIds: ReadonlySet<string>): void => {
  let pruned = false;
  for (const id of closedSessions) {
    if (listedIds.has(id)) continue;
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
        ...(status.reason ? { "@agent_waiting_reason": status.reason } : {}),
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
    "@corvi_command": record.label,
    "@corvi_notify": record.notify === "on-failure" ? "failure" : record.notify ? "1" : "0",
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
