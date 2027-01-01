/**
 * The inbox loop of a pane of a change: ask Corvi for the notice
 * (`corvi inbox next`, a long poll) and submit it as a turn of this session, forever.
 *
 * Corvi answers with a notice only when this pane's agent sits idle with something in its inbox it has
 * not been told about, answers from the user or review threads the user sent it, so the agent that
 * stopped is woken to read them. A working agent whose questions go through Corvi hears of them at the
 * end of its next Corvi tool call instead. Corvi types that line into the harnesses
 * it types turns into; the others, whose turns come from their extension, run this.
 *
 * Each agent integration is loaded outside Corvi's module graph and carries its own copy of this
 * module (`integrations/pi/src/inbox-core.ts` and `integrations/opencode/src/inbox-core.ts`).
 * `integrations/pi/test/same-as-opencode.test.ts` pins the two copies byte-for-byte identical so they cannot drift.
 */

/** What one CLI call produced. */
export type InboxExecResult = { readonly code: number; readonly stdout: string; readonly stderr: string };

/** The side effects the loop needs, supplied by the harness wiring or a test. */
export type InboxHarness = {
  /** Run the Corvi CLI with these arguments. */
  readonly exec: (args: readonly string[]) => Promise<InboxExecResult>;
  /** Submit the notice as a user turn in this session. */
  readonly submit: (text: string) => void | Promise<void>;
  /** Wait before re-issuing a call; resolves early when the loop is stopped. */
  readonly sleep: (ms: number) => Promise<void>;
  /** Stop the loop (disposal / reload / test abort). */
  readonly signal: AbortSignal;
  readonly log?: (message: string) => void;
  /** Jitter source; tests inject a fixed value to pin the backoff. */
  readonly random?: () => number;
};

type NextResult = { readonly status: "notice"; readonly text: string } | { readonly status: "none" };

const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30_000;
const LOG_EVERY_MS = 30_000;

const backoffMs = (attempt: number, random: () => number): number => {
  const capped = Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
  return Math.round(capped / 2 + random() * (capped / 2));
};

const parse = (text: string): NextResult | undefined => {
  try {
    const value = JSON.parse(text) as { status?: unknown; text?: unknown };
    if (value.status === "none") return { status: "none" };
    if (value.status === "notice" && typeof value.text === "string") {
      return { status: "notice", text: value.text };
    }
    return undefined;
  } catch {
    return undefined;
  }
};

/** Resolve with the value, or with `undefined` as soon as the signal aborts. */
const untilAborted = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T | undefined> => {
  if (signal.aborted) return Promise.resolve(undefined);
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) =>
      signal.addEventListener("abort", () => resolve(undefined), { once: true }),
    ),
  ]);
};

/** Whether this pane runs the loop: it is a Corvi pane, of a change, and not a subagent's (a subagent
 * only hears from who started it). Wherever its questions go, the user can send it review threads. */
export const inboxOfSession = (env: NodeJS.ProcessEnv = process.env): boolean =>
  (env.CORVI_SESSION_ID ?? "") !== "" &&
  (env.CORVI_CHANGE_ID ?? "") !== "" &&
  (env.CORVI_SUBAGENT_ID ?? "").trim() === "";

/** The loop: next -> submit, forever. A failed call backs off (and is logged at most every thirty
 * seconds); a notice that fails to submit is logged and dropped, since the agent still reads the
 * answers on its next Corvi tool call. */
export const inboxLoop = async (harness: InboxHarness): Promise<void> => {
  const random = harness.random ?? Math.random;
  let attempt = 0;
  let loggedAt = 0;
  while (!harness.signal.aborted) {
    const result = await untilAborted(harness.exec(["inbox", "next", "--json"]), harness.signal);
    if (result === undefined || harness.signal.aborted) return;
    const next = result.code === 0 ? parse(result.stdout) : undefined;
    if (next === undefined) {
      const now = Date.now();
      if (attempt === 0 || now - loggedAt >= LOG_EVERY_MS) {
        loggedAt = now;
        harness.log?.(
          result.code === 0
            ? "corvi inbox next answered malformed JSON"
            : `corvi inbox next exited ${result.code}: ${result.stderr.trim()}`,
        );
      }
      await harness.sleep(backoffMs(attempt, random));
      attempt += 1;
      continue;
    }
    attempt = 0;
    if (next.status !== "notice") continue;
    try {
      await untilAborted(Promise.resolve(harness.submit(next.text)), harness.signal);
    } catch (error) {
      harness.log?.(
        `submitting the inbox notice failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
};
