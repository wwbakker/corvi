/**
 * Delivering a subagent's settled turn to Corvi (`corvi subagent turn`) so that a server that is
 * briefly unreachable does not lose it.
 *
 * The hook that settles a turn first writes it to the subagent's outbox (one file per turn, under
 * the reporters' directory), held for the hook's own budget (`notBefore`), and then relays it
 * itself, retrying with backoff (`deliverTurn`). It removes the file once Corvi took the turn. A
 * turn it could not deliver in its budget — or that it never got to, because the hook was killed —
 * is still on disk, and the session's reporter, which lives as long as the agent does, sends what
 * is there, oldest first, until Corvi takes it (`createOutboxDrain`). Every turn carries an
 * idempotency key, so a turn sent twice (delivered, but the answer lost) is still recorded once.
 *
 * A refusal that no retry can change (a usage error, an unknown subagent) is not retried: the turn
 * is dropped with a log line, so it does not hold back the turns behind it.
 *
 * The outbox is the subagent's, not the agent process's: a new agent in the same pane drains what
 * an earlier one left. Turns nobody delivered for a day are swept (`sweepOutboxes`): by then the
 * reply is moot.
 *
 * The Claude and antigravity integrations each carry this file, byte for byte
 * (`tests/integration/app/relayParity.test.ts` pins them equal): each is loaded outside Corvi's module graph.
 */
import { execFile } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { logLine } from "./log.ts";

/** One turn to deliver: the `corvi` arguments that relay it, and the idempotency key among them. */
export type PendingTurn = { readonly key: string; readonly args: readonly string[] };

/** How long one `corvi subagent turn` call may take. */
const CALL_TIMEOUT_MS = 15_000;
/** The shortest call worth starting: less than this and a reachable server would still time out. */
const MIN_CALL_MS = 1_000;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** How often a reporter that keeps failing says so in the log. */
const LOG_EVERY_MS = 30_000;
/** A turn nobody delivered for this long is swept. */
const OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** The `corvi` exit codes no retry changes: a usage error, and a refusal (an unknown subagent). */
const PERMANENT_EXITS: ReadonlySet<number> = new Set([2, 4]);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The wait before attempt `attempt + 1`: exponential, capped, with jitter in its upper half. */
export const retryDelayMs = (attempt: number, random: () => number = Math.random): number => {
  const capped = Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
  return Math.round(capped / 2 + random() * (capped / 2));
};

const durationFrom = (env: Record<string, string | undefined>, name: string, fallback: number): number => {
  const raw = env[name];
  const value = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

/** How long a hook keeps retrying before it leaves the turn to the reporter: well inside the stop
 * hook's own 30s timeout. `CORVI_RELAY_BUDGET_MS` overrides it. */
export const relayBudgetMs = (env: Record<string, string | undefined>): number =>
  durationFrom(env, "CORVI_RELAY_BUDGET_MS", 15_000);

/** How long a reporter whose agent is gone keeps delivering what is left before it exits.
 * `CORVI_RELAY_GRACE_MS` overrides it. */
export const relayGraceMs = (env: Record<string, string | undefined>): number =>
  durationFrom(env, "CORVI_RELAY_GRACE_MS", 120_000);

/** What one relay call came to: taken, refused for good, or failed in a way a retry may fix. */
type CallOutcome =
  | { readonly delivered: true }
  | { readonly delivered: false; readonly permanent: boolean; readonly detail: string };

/** The exit code `corvi` gives a call it refuses as wrongly made: an unknown option, for one. */
const USAGE_EXIT = 2;

/** The arguments without the option that says the turn failed, or undefined when they have none.
 * Only options are looked at: what follows `--` is the reply. */
const withoutFailed = (args: readonly string[]): readonly string[] | undefined => {
  const at = args.findIndex((arg) => arg === "--" || arg.startsWith("--failed="));
  return at === -1 || args[at] === "--" ? undefined : args.toSpliced(at, 1);
};

/** One call. A `corvi` older than the plugin refuses `--failed` as a usage error; the turn still has
 * to settle, so it goes again without it, and its text says what happened. */
const relayOnce = (args: readonly string[], timeoutMs: number): Promise<CallOutcome> =>
  new Promise((resolve) => {
    execFile("corvi", [...args], { timeout: timeoutMs }, (error, _stdout, stderr) => {
      if (error === null) return resolve({ delivered: true });
      const code = (error as { code?: unknown }).code;
      const plain = code === USAGE_EXIT ? withoutFailed(args) : undefined;
      if (plain !== undefined) return resolve(relayOnce(plain, timeoutMs));
      resolve({
        delivered: false,
        permanent: typeof code === "number" && PERMANENT_EXITS.has(code),
        detail: stderr.trim() || error.message,
      });
    });
  });

/** A call's timeout: at most `CALL_TIMEOUT_MS`, and no later than the deadline. */
const callTimeout = (deadline: number): number =>
  Math.max(MIN_CALL_MS, Math.min(CALL_TIMEOUT_MS, deadline - Date.now()));

/** A name for one stop of a turn that nothing else names, for its idempotency key: unique enough
 * that two stops never share it, and the same for every retry of this one. */
export const stopNonce = (): string =>
  `${process.pid.toString(36)}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** Where a subagent's undelivered turns wait, under the reporters' directory. */
export const outboxDir = (reporterDir: string, subagentId: string): string =>
  join(reporterDir, "outbox", subagentId.replace(/[^A-Za-z0-9_-]/g, "_"));

const fileOf = (dir: string, key: string): string => join(dir, `${key.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);

/** Put a turn in the outbox, held from the reporter until `notBefore`: written beside its place
 * and renamed into it, so a reader never sees half of it. Answers its file. */
const enqueueTurn = (dir: string, turn: PendingTurn, now: number, notBefore: number): string => {
  const path = fileOf(dir, turn.key);
  const temporary = `${path}.${process.pid}.tmp`;
  const text = JSON.stringify({ key: turn.key, args: turn.args, at: now, notBefore });
  // A sweep can remove the outbox between its creation and the write: then create it again.
  for (let attempt = 0; ; attempt += 1) {
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(temporary, text);
      renameSync(temporary, path);
      return path;
    } catch (error) {
      if ((error as { code?: unknown }).code !== "ENOENT" || attempt >= 2) throw error;
    }
  }
};

type Queued = {
  readonly path: string;
  readonly turn: PendingTurn;
  readonly at: number;
  readonly notBefore: number;
};

/** The turns waiting, oldest first. A file that is not a turn is dropped: no retry would read it. */
const queued = (dir: string): readonly Queued[] => {
  let names: readonly string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .flatMap((name): Queued[] => {
      const path = join(dir, name);
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        // Delivered and removed since the listing.
        return [];
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      const { key, args, at, notBefore } =
        typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
      if (
        typeof key !== "string" ||
        !Array.isArray(args) ||
        !args.every((arg) => typeof arg === "string") ||
        typeof at !== "number"
      ) {
        logLine(`turn outbox: dropping ${path}, which is not a turn`);
        rmSync(path, { force: true });
        return [];
      }
      return [
        {
          path,
          turn: { key, args: args as string[] },
          at,
          notBefore: typeof notBefore === "number" ? notBefore : 0,
        },
      ];
    })
    .toSorted((one, other) => one.at - other.at || one.path.localeCompare(other.path));
};

/** What a hook's delivery came to. `queued` means the turn waits in the outbox for the reporter. */
export type DeliveryOutcome =
  | { readonly status: "delivered" }
  | { readonly status: "refused"; readonly detail: string }
  | { readonly status: "queued"; readonly attempts: number; readonly detail: string };

/** A hook's delivery of a settled turn. The turn is on disk before the first attempt, so a hook
 * killed mid-retry still leaves it for the reporter. While older turns wait it only queues, so
 * replies keep their order; otherwise it retries with backoff until Corvi takes it or `budgetMs`
 * has passed, and removes it once taken (or refused for good). */
export const deliverTurn = async (
  dir: string,
  turn: PendingTurn,
  budgetMs: number,
): Promise<DeliveryOutcome> => {
  const now = Date.now();
  const deadline = now + budgetMs;
  const behind = queued(dir).filter((one) => one.turn.key !== turn.key).length > 0;
  // Held from the reporter while this hook tries, and for a moment after, so the two do not send
  // it at once; a hook that dies leaves it to the reporter from then on. Behind older turns it is
  // the reporter's at once.
  const path = enqueueTurn(dir, turn, now, behind ? now : deadline + MIN_CALL_MS);
  if (behind) return { status: "queued", attempts: 0, detail: "older turns are still waiting" };
  let detail = "no attempt fit in the budget";
  for (let attempt = 0; ; attempt += 1) {
    if (attempt > 0 && deadline - Date.now() < MIN_CALL_MS)
      return { status: "queued", attempts: attempt, detail };
    const outcome = await relayOnce(turn.args, callTimeout(deadline));
    if (outcome.delivered) {
      rmSync(path, { force: true });
      return { status: "delivered" };
    }
    if (outcome.permanent) {
      rmSync(path, { force: true });
      return { status: "refused", detail: outcome.detail };
    }
    detail = outcome.detail;
    const wait = retryDelayMs(attempt);
    if (deadline - Date.now() - wait < MIN_CALL_MS)
      return { status: "queued", attempts: attempt + 1, detail };
    await sleep(wait);
  }
};

/** The reporter's side of the outbox: `tick` sends the oldest turn when it is due, and
 * `drainUntil` keeps sending until the outbox is empty or the deadline passes. */
export type OutboxDrain = {
  readonly tick: (deadline?: number) => Promise<void>;
  readonly drainUntil: (deadline: number) => Promise<void>;
};

export const createOutboxDrain = (dir: string, source: string): OutboxDrain => {
  let attempt = 0;
  let dueAt = 0;
  let loggedAt = 0;

  /** The oldest turn's next attempt, no later than `deadline` when one is given. Only the oldest:
   * a newer turn never overtakes it. */
  const tick = async (deadline: number = Number.POSITIVE_INFINITY): Promise<void> => {
    if (Date.now() < dueAt) return;
    const oldest = queued(dir)[0];
    if (oldest === undefined || Date.now() < oldest.notBefore) return;
    const outcome = await relayOnce(oldest.turn.args, callTimeout(deadline));
    if (outcome.delivered || outcome.permanent) {
      rmSync(oldest.path, { force: true });
      if (!outcome.delivered) logLine(`${source}: dropped queued turn ${oldest.turn.key}: ${outcome.detail}`);
      else if (attempt > 0)
        logLine(`${source}: relayed queued turn ${oldest.turn.key} after ${attempt + 1} attempts`);
      attempt = 0;
      dueAt = 0;
      loggedAt = 0;
      return;
    }
    if (attempt === 0 || Date.now() - loggedAt >= LOG_EVERY_MS) {
      loggedAt = Date.now();
      logLine(
        `${source}: relaying queued turn ${oldest.turn.key} failed (attempt ${attempt + 1}): ${outcome.detail}`,
      );
    }
    dueAt = Date.now() + retryDelayMs(attempt);
    attempt += 1;
  };

  const drainUntil = async (deadline: number): Promise<void> => {
    while (Date.now() < deadline) {
      const oldest = queued(dir)[0];
      if (oldest === undefined) return;
      await tick(deadline);
      const next = Math.max(dueAt, oldest.notBefore);
      await sleep(Math.max(0, Math.min(next - Date.now(), deadline - Date.now(), 250)));
    }
    const left = queued(dir).length;
    if (left > 0) logLine(`${source}: exiting with ${left} turn(s) still queued in ${dir}`);
  };

  return { tick, drainUntil };
};

/** Remove the turns no reporter delivered for a day, and the outboxes left empty. */
export const sweepOutboxes = (reporterDir: string, now: number = Date.now()): void => {
  const root = join(reporterDir, "outbox");
  let subagents: readonly string[];
  try {
    subagents = readdirSync(root);
  } catch {
    return;
  }
  for (const subagent of subagents) {
    const dir = join(root, subagent);
    let names: readonly string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(dir, name);
      try {
        if (now - statSync(path).mtimeMs > OUTBOX_MAX_AGE_MS) rmSync(path, { force: true });
      } catch {
        // Delivered and removed since the listing.
      }
    }
    try {
      // Not recursive: a turn a hook queued since the listing keeps its outbox (the call fails).
      if (readdirSync(dir).length === 0) rmdirSync(dir);
    } catch {
      // A hook just wrote to it, or another reporter removed it.
    }
  }
};
