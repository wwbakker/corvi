/**
 * What is agy's own about the files its hooks and its reporter share (`./reporter-files.ts`):
 * where they live, under Corvi's state directory (`$XDG_STATE_HOME/corvi`, the directory the app log
 * is in), and what a state read back from them holds.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { ReportedState } from "../agent-state.ts";

/** Where the reporters keep their files: under Corvi's own state directory. */
export const reporterDir = (env: Record<string, string | undefined>): string =>
  join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "corvi", "antigravity-reporter");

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
  const { seq, status, reason, message, sessionName } = parsed as Record<string, unknown>;
  if (typeof seq !== "number" || !isStatus(status)) return undefined;
  return {
    seq,
    status,
    ...(status === "waiting" && (reason === "done" || reason === "input") ? { reason } : {}),
    ...(typeof message === "string" ? { message } : {}),
    ...(typeof sessionName === "string" ? { sessionName } : {}),
  };
};
