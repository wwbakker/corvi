/**
 * What is Claude's own about the files its hooks and its reporter share (`./reporter-files.ts`):
 * where they live, under Corvi's state directory (`$XDG_STATE_HOME/corvi`, the directory the app log
 * is in), and what a state read back from them holds.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { ReportedState, ResumeWatch } from "../agent-state.ts";

/** Where the reporters keep their files: under Corvi's own state directory. */
export const reporterDir = (env: Record<string, string | undefined>): string =>
  join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "corvi", "claude-reporter");

const isStatus = (value: unknown): value is ReportedState["status"] =>
  value === "working" || value === "waiting" || value === "clear";

/** The last state written, or undefined when there is none (or it cannot be read). */
export const readState = (path: string): ReportedState | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { seq, status, reason, message, blocked, childrenAtPrompt, sessionName, agentSession, resumeWatch } =
    parsed as Record<string, unknown>;
  if (typeof seq !== "number" || !isStatus(status)) return undefined;
  const watch = resumeWatchOf(resumeWatch);
  return {
    seq,
    status,
    ...(status === "waiting" && (reason === "done" || reason === "input") ? { reason } : {}),
    ...(typeof message === "string" ? { message } : {}),
    ...(blocked === true ? { blocked: true } : {}),
    ...(blocked === true && isPidList(childrenAtPrompt) ? { childrenAtPrompt } : {}),
    ...(typeof sessionName === "string" ? { sessionName } : {}),
    ...(typeof agentSession === "string" ? { agentSession } : {}),
    ...(watch === undefined ? {} : { resumeWatch: watch }),
  };
};

const isPidList = (value: unknown): value is readonly number[] =>
  Array.isArray(value) && value.every((pid) => Number.isInteger(pid) && pid > 0);

const resumeWatchOf = (value: unknown): ResumeWatch | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const { transcript, offset } = value as Record<string, unknown>;
  return typeof transcript === "string" && typeof offset === "number" && offset >= 0
    ? { transcript, offset }
    : undefined;
};
