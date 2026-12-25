/** Terminal session logging, wall-time tracing, timing env overrides, and runtime availability. */
import { appendFileSync } from "node:fs";
import { envNumber } from "@corvi/terminal-host/node/env";

export const SNAPSHOT_CADENCE_MS = 5000;
export const MAX_BATCH_BYTES = 256 * 1024;
/** A hub pauses the host connection when more than this waits for its screen's parser, and resumes it
 * at the lower bound. Every session shares the connection, so the bounds are small: what waits is
 * also how long the others' output and replies wait. */
export const PAUSE_UNAPPLIED_BYTES = 1024 * 1024;
export const RESUME_UNAPPLIED_BYTES = 256 * 1024;
export const SWEEP_TICK_MS = 250;
const TRACE_PERIOD_MS = 5000;

/** A millisecond override from the environment, or the fallback (allowing explicit `0`). */
export const envMs = (name: string, fallback: number): number => envNumber(name, fallback, 0);

export const cadenceMs = (): number => envMs("CORVI_SCREEN_CADENCE_MS", SNAPSHOT_CADENCE_MS);
export const tracePeriodMs = (): number => envMs("CORVI_TERMINAL_TRACE_MS", TRACE_PERIOD_MS);

/** Append a terminal line to the app log (or stderr). */
export const logLine = (text: string): void => {
  const log = process.env.CORVI_LOG;
  try {
    if (log !== undefined && log !== "") appendFileSync(log, `[${new Date().toISOString()}] ${text}\n`);
    else console.error(text);
  } catch {
    // a failure to log a failure is never a crash
  }
};

/** Append a terminal failure to the app log (or stderr). */
export const logFailure = (message: string, error: unknown): void => {
  logLine(`[terminals] ${message}: ${error instanceof Error ? error.message : String(error)}`);
};

export const traceEnabled = (): boolean => process.env.CORVI_TERMINAL_TRACE === "1";

/** Trace one terminal operation with the wall time it took (when `CORVI_TERMINAL_TRACE=1`). */
export const trace = (message: string, startedAt: number): void => {
  if (!traceEnabled()) return;
  logLine(`[terminals] ${message} (${Date.now() - startedAt} ms)`);
};

const onBun = (process.versions as Record<string, string | undefined>).bun !== undefined;

/** Why a terminal cannot start here, if it cannot. */
export const terminalUnavailable = (): string | undefined =>
  onBun && process.env.CORVI_HOST_RUNTIME === undefined
    ? "the terminal needs Node — Bun never delivers pty output; run the server with Node (`bun run dev` does)"
    : undefined;
