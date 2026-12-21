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
import { LOCAL_WORKER, type WorkerId } from "@corvi/contracts/runners";
import type { SessionInfo } from "@corvi/terminals/node/workers";
import type { SessionEnvironment } from "@corvi/workers/protocol";
import type { TerminalOwner } from "./owner.ts";
import { closedSessions as storedClosedSessions, saveClosed, type WindowRecord } from "./registry.ts";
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

export const cliBinDir = (): string =>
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

/** This machine's base for a pane: the server's environment, scrubbed, with the checkout's CLI
 * first on `PATH`. Another worker has its own base and its own CLI. */
export const machineBase = (): Record<string, string> => {
  const base = childEnv(process.env);
  const cli = cliBinDir();
  base.PATH = base.PATH === undefined ? cli : `${cli}:${base.PATH}`;
  return base;
};

/** What Corvi changes in a pane's environment, wherever the pane runs, and the environment that
 * makes of `base`: whose pane it is, where Corvi's log is, the window's own variables over those,
 * no tmux of the server's, and every harness's pane variables. */
const paneChanges = (
  base: Readonly<Record<string, string>>,
  owner: TerminalOwner,
  dir: string,
  own: Readonly<Record<string, string>>,
): { set: Record<string, string>; unset: string[]; whole: Record<string, string> } => {
  const set: Record<string, string> = {
    ...ownerVariables(owner, dir),
    [env("LOG")]: join(stateDir(), "log"),
    ...own,
  };
  const unset = new Set(["TMUX", "TMUX_PANE"].filter((name) => !(name in set)));
  const whole = { ...base, ...set };
  for (const name of unset) delete whole[name];
  // Every harness's pane variables, for any of its programs started in this pane (Corvi's
  // extension, its MCP server, what the pane draws), whether Corvi starts it or the user does.
  const skillsDir = whole[SKILLS_DIR_VARIABLE];
  const pane: PaneContext = {
    ownSubagents: keepsOwnSubagents(subagentsOfPane(whole)),
    mcpEnvironment: corviMcpEnvironment(whole),
    ...(skillsDir === undefined || skillsDir === "" ? {} : { skillsDir }),
  };
  for (const harness of HARNESSES.all) {
    for (const [name, value] of Object.entries(harness.paneEnvironment(whole, pane))) {
      if (value === undefined) {
        delete whole[name];
        delete set[name];
        unset.add(name);
      } else {
        whole[name] = value;
        set[name] = value;
        unset.delete(name);
      }
    }
  }
  return { set, unset: [...unset], whole };
};

/** The owner's context for a window on this machine: scrubbed env + Corvi vars + checkout CLI on
 * PATH. */
export const paneEnv = (
  owner: TerminalOwner,
  dir: string,
  /** The window's own variables, over everything else. Given here rather than merged afterwards,
   * so the ones Corvi's MCP server reads reach a harness's own copy of its environment too. */
  own: Readonly<Record<string, string>> = {},
): Record<string, string> => paneChanges(machineBase(), owner, dir, own).whole;

/** What Corvi sets in a pane (`set`), and the pane's whole environment on this machine (`whole`).
 * A session in a container is given the first: this machine's own environment is not the image's. */
export const paneVariables = (
  owner: TerminalOwner,
  dir: string,
  own: Readonly<Record<string, string>> = {},
): { readonly set: Record<string, string>; readonly whole: Record<string, string> } => {
  const { set, whole } = paneChanges(machineBase(), owner, dir, own);
  return { set, whole };
};

/** A pane's environment as its opener states it to a worker. The local worker gets the whole
 * one, on the server's own as the base: that worker is this machine's and may have been started
 * long before the server, so what it would inherit is older. Any other worker gets only Corvi's
 * changes, over its own environment: the server's is another machine's. */
export const paneEnvironment = (
  worker: WorkerId,
  owner: TerminalOwner,
  dir: string,
  own: Readonly<Record<string, string>> = {},
): SessionEnvironment => {
  if (worker === LOCAL_WORKER)
    return { inherit: false, set: paneChanges(machineBase(), owner, dir, own).whole };
  // Over nothing: what a harness derives from the environment it is shown must not carry this
  // machine's own values to another one.
  const { set, unset } = paneChanges({}, owner, dir, own);
  return { inherit: true, set, unset };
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

const closedSessions = new Map<string, WorkerId>();
let closedLoaded = false;

export const loadClosed = (): void => {
  if (closedLoaded) return;
  closedLoaded = true;
  for (const { id, worker } of storedClosedSessions()) closedSessions.set(id, worker);
};

const saveClosedSessions = (): void =>
  saveClosed([...closedSessions].map(([id, worker]) => ({ id, worker })));

export const markClosed = (sessionId: string, worker: WorkerId): void => {
  loadClosed();
  closedSessions.set(sessionId, worker);
  saveClosedSessions();
};

/** Whether Corvi was asked to close this session, so its end is no failure. Known for as long as its
 * worker lists the session, dead or alive. */
export const isClosedSession = (sessionId: string): boolean => {
  loadClosed();
  return closedSessions.has(sessionId);
};

/** Forget the closed sessions their worker no longer lists. `listed` are the ids the workers that
 * were `asked` hold; a worker that was not asked says nothing about its own. */
export const pruneClosedSessions = (
  listed: ReadonlySet<string>,
  asked: (worker: WorkerId) => boolean,
): void => {
  loadClosed();
  let pruned = false;
  for (const [id, worker] of closedSessions) {
    if (listed.has(id) || !asked(worker)) continue;
    closedSessions.delete(id);
    pruned = true;
  }
  if (pruned) saveClosedSessions();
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
