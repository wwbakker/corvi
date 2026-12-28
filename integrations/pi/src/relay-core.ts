/**
 * Shared subagent conversational relay loop (`next` -> `submit` -> `settled` -> `turn`), with
 * exponential backoff + jitter, rate-limited failure logging, and shared abort-signal racing.
 *
 * Each agent integration is loaded outside Corvi's module graph and carries its own copy of this
 * module (`integrations/pi/src/relay-core.ts` and `integrations/opencode/src/relay-core.ts`).
 * `integrations/pi/test/same-as-opencode.test.ts` pins the two copies byte-for-byte identical so they cannot drift.
 */

/** What one CLI call produced. */
export type ExecResult = { readonly code: number; readonly stdout: string; readonly stderr: string };
export type Exec = (args: readonly string[]) => Promise<ExecResult>;

/** A run that ended without an answer, and why (a usage limit, an API error), with what it had said
 * by then when it said anything. */
export type FailedRun = { readonly failed: string; readonly text?: string };

/** The side effects the loop needs, supplied by the harness wiring or a test. */
export type RelayHarness = {
  /** Run the Corvi CLI with these arguments. */
  readonly exec: Exec;
  /** Submit an inbound message as a user turn in this session. */
  readonly submit: (text: string) => void | Promise<void>;
  /** Resolve with the settled run's assistant text, undefined when it settled with none, or how it
   * failed. */
  readonly settled: () => Promise<string | FailedRun | undefined>;
  /** Wait before re-issuing a call. */
  readonly sleep: (ms: number) => Promise<void>;
  /** Stop the loop (disposal / reload / test abort). */
  readonly signal?: AbortSignal;
  readonly log?: (message: string) => void;
  /** Jitter source; tests inject a fixed value to pin the backoff. */
  readonly random?: () => number;
};

type NextResult =
  | { readonly status: "message"; readonly message: { readonly number: number; readonly body: string } }
  | { readonly status: "interrupted" | "none" };

const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30_000;
const LOG_EVERY_MS = 30_000;

const backoffMs = (attempt: number, random: () => number): number => {
  const capped = Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
  return Math.round(capped / 2 + random() * (capped / 2));
};

type LogGate = { fail(message: string): void; ok(): void };

const createLogGate = (log: ((message: string) => void) | undefined, everyMs = LOG_EVERY_MS): LogGate => {
  let lastAt = 0;
  let due = true;
  return {
    fail: (message: string): void => {
      const now = Date.now();
      if (!due && now - lastAt < everyMs) return;
      due = false;
      lastAt = now;
      log?.(message);
    },
    ok: (): void => {
      due = true;
    },
  };
};

const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

const abortPromises = new WeakMap<AbortSignal, Promise<undefined>>();
const aborted = (signal: AbortSignal): Promise<undefined> => {
  if (signal.aborted) return Promise.resolve(undefined);
  const existing = abortPromises.get(signal);
  if (existing !== undefined) return existing;
  const promise = new Promise<undefined>((resolve) =>
    signal.addEventListener("abort", () => resolve(undefined), { once: true }),
  );
  abortPromises.set(signal, promise);
  return promise;
};

/** Resolve with the value, or with `undefined` as soon as the signal aborts. */
export const abortable = <T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | undefined> => {
  if (signal === undefined) return promise;
  return Promise.race([promise, aborted(signal)]);
};

/** Sleep, resolving early when the runtime is torn down. */
export const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal === undefined) return new Promise((resolve) => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void aborted(signal).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
};

const parse = <T>(text: string): T | undefined => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
};

type CallResult<T> = { readonly value: T } | { readonly failed: string };

const call = async <T>(harness: RelayHarness, args: readonly string[]): Promise<CallResult<T>> => {
  const result = await harness.exec(args);
  if (result.code !== 0) {
    return { failed: `corvi ${args.join(" ")} exited ${result.code}: ${result.stderr.trim()}` };
  }
  const value = parse<T>(result.stdout);
  return value === undefined ? { failed: `corvi ${args.join(" ")} answered malformed JSON` } : { value };
};

/** The exit code `corvi` gives a call it refuses as wrongly made: an unknown option, for one. */
const USAGE_EXIT = 2;

/** What a failed run relays as its text. */
const failedText = (run: FailedRun): string => {
  const said = run.text?.trim() ?? "";
  return said === ""
    ? `(the turn failed: ${run.failed})`
    : `${said}\n\n(the turn then failed: ${run.failed})`;
};

const relayTurn = async (
  harness: RelayHarness,
  subagentId: string,
  run: string | FailedRun,
  key: string,
  inReplyTo: number,
): Promise<void> => {
  const gate = createLogGate(harness.log);
  const text = typeof run === "string" ? run : failedText(run);
  let failed = typeof run === "string" ? [] : [`--failed=${run.failed}`];
  for (let attempt = 0; ; attempt += 1) {
    if (harness.signal?.aborted) return;
    const result = await abortable(
      harness.exec([
        "subagent",
        "turn",
        "--subagent",
        subagentId,
        "--idempotency-key",
        key,
        "--in-reply-to",
        String(inReplyTo),
        ...failed,
        "--json",
        "--",
        text,
      ]),
      harness.signal,
    );
    if (result === undefined || isAborted(harness.signal)) return;
    if (result.code === 0) return;
    if (result.code === USAGE_EXIT && failed.length > 0) {
      // A `corvi` older than this extension does not know the option. The turn still has to settle,
      // and its text says what happened.
      failed = [];
      continue;
    }
    gate.fail(`relaying the turn failed (attempt ${attempt + 1}): ${result.stderr.trim()}`);
    await harness.sleep(backoffMs(attempt, harness.random ?? Math.random));
  }
};

/** The loop: next -> submit -> settle -> turn, forever. */
export const relayLoop = async (subagentId: string, harness: RelayHarness): Promise<void> => {
  const random = harness.random ?? Math.random;
  const gate = createLogGate(harness.log);
  let after: number | undefined;
  let attempt = 0;
  while (!harness.signal?.aborted) {
    const next = await abortable(
      call<NextResult>(harness, [
        "subagent",
        "next",
        "--subagent",
        subagentId,
        "--json",
        ...(after === undefined ? [] : ["--after", String(after)]),
      ]),
      harness.signal,
    );
    if (next === undefined || isAborted(harness.signal)) return;
    if ("failed" in next) {
      gate.fail(next.failed);
      await harness.sleep(backoffMs(attempt, random));
      attempt += 1;
      continue;
    }
    if (next.value.status === "interrupted") {
      gate.fail("the previous turn did not settle; waiting for a new message");
      await harness.sleep(backoffMs(attempt, random));
      attempt += 1;
      continue;
    }
    gate.ok();
    attempt = 0;
    if (next.value.status !== "message") continue;
    const message = next.value.message;
    after = message.number;
    try {
      await abortable(Promise.resolve(harness.submit(message.body)), harness.signal);
    } catch (error) {
      harness.log?.(
        `submitting message ${message.number} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (isAborted(harness.signal)) return;
    const settled = await abortable(harness.settled(), harness.signal);
    if (isAborted(harness.signal)) return;
    const reply =
      typeof settled === "object" || (settled !== undefined && settled.trim() !== "")
        ? settled
        : "(the run ended without a reply)";
    await relayTurn(harness, subagentId, reply, `turn-${message.number}`, message.number);
  }
};

/** The subagent id this session carries, from the environment the host seeded. */
export const subagentOfSession = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const id = env.CORVI_SUBAGENT_ID?.trim();
  return id === undefined || id === "" ? undefined : id;
};
