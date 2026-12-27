/**
 * Deadlines and condition waits shared by every test — the root harness and the package tests —
 * so a package test waits the same way the suite does.
 *
 * Waiting is condition-driven throughout: a test never sleeps for a duration it guessed. A wait
 * still needs a deadline, and that deadline is a claim about the machine's speed, so `budget`
 * states it normally and scales it by how busy the machine is.
 */
import { cpus, loadavg } from "node:os";

/** How contended the machine is right now, as a multiplier: 1 on an idle box, up to 4 when it is
 * oversubscribed. The suite runs beside whatever else is on the machine — agents, browsers,
 * editors — and a deadline tuned on an idle box is a cascade waiting to happen. The one-minute
 * load is measured against a quarter of the cores, so a machine busy enough to slow a browser
 * test down scales its deadlines. */
const loadFactor = (): number => {
  const cores = Math.max(1, cpus().length);
  const load = loadavg()[0] ?? 0;
  return Math.min(4, Math.max(1, load / Math.max(1, cores * 0.25)));
};

/** How long the suite is willing to wait, for a wait deadline or a test timeout alike: `ms` on an
 * idle machine, scaled by its load and by `CORVI_TEST_WAIT_SCALE` (CI's own factor: `3` triples
 * every deadline and every test timeout). The scaling is multiplicative on purpose: a wait's
 * deadline must stay inside its test's timeout, and scaling both together keeps that true whatever
 * the factor. Test timeouts get it without calling this: they are literals, which the `bun:test`
 * preload passes through here (`./timeouts.ts`). */
export const budget = (ms: number): number =>
  Math.round(ms * loadFactor() * (Number(process.env.CORVI_TEST_WAIT_SCALE) || 1));

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The first stack frame outside this module: the test line that started the wait. */
const callerOf = (stack: string | undefined): string => {
  // Bun's frames name the file by path, Node's by `file://` URL: neither is this module's caller.
  const here = [decodeURIComponent(new URL(import.meta.url).pathname), import.meta.url];
  const frame = (stack ?? "")
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .find((line) => line.startsWith("at ") && !here.some((name) => line.includes(name)));
  return frame?.replace(/^at\s+/, "") ?? "an unknown caller";
};

/** A value as a short, unambiguous string for a failure message or a log line: a string keeps its quotes, so `"1"`
 * and `1` read differently. */
const shown = (value: unknown): string => {
  let text: string;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
};

const FIRST_STEP = 10;
const LONGEST_STEP = 200;

/** Read until `accept` takes a value or the budget runs out, and return the last value read. The
 * time between reads is the one timer, shared by every wait rather than repeated in each test: short
 * at first, so that a fact that is nearly there costs nothing, and doubling up to 200ms, so that a long
 * wait leaves the machine alone. A given `stepMs` is kept throughout: a wait that compares two reads
 * needs one, since the time between them is what it tests. `budgetMs` is a failure deadline, never a
 * guess at when the fact arrives. */
const readUntil = async <T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  budgetMs: number,
  stepMs: number | undefined,
): Promise<T> => {
  const deadline = Date.now() + budgetMs;
  let last = await read();
  for (
    let step = FIRST_STEP;
    !accept(last) && Date.now() < deadline;
    step = Math.min(step * 2, LONGEST_STEP)
  ) {
    await sleep(stepMs ?? step);
    last = await read();
  }
  return last;
};

/** Poll until a value is what it should be — equal by value, so an array or an object compares by
 * its contents — and fail if it never is: the error names where the
 * wait was called, what it wanted and what it last read. Ignoring a wait is therefore harmless —
 * there is no result left to check — and a wrong condition fails its test instead of waiting out
 * its whole budget and passing. It resolves with the last value read, equal to `want`. */
export const until = async <T>(
  read: () => Promise<T>,
  want: T,
  budgetMs = budget(30_000),
  stepMs?: number,
): Promise<T> => {
  // Captured up front: after the first `await` the stack no longer reaches the caller.
  const caller = new Error().stack;
  const met = (value: T): boolean => Bun.deepEquals(value, want, true);
  const last = await readUntil(read, met, budgetMs, stepMs);
  if (!met(last)) {
    throw new Error(
      `until: gave up after ${budgetMs}ms at ${callerOf(caller)}: wanted ${shown(want)}, last read ${shown(last)}`,
    );
  }
  return last;
};

/** Read until `accept` takes a value, and return the last value read whether it did or not. This
 * is for the caller that checks the value itself: one that accepts any of several values, or that
 * builds its own failure message. That check is the caller's job, so it must not drop the result;
 * a wait that does not care about the value wants `until` or `waitFor`, which fail on their own.
 * A poll that runs out says so on stderr, where it was called and what it last read, so a slow
 * condition shows up even when the check after it passes. */
export const poll = async <T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  budgetMs = budget(30_000),
  stepMs?: number,
): Promise<T> => {
  const caller = new Error().stack;
  const last = await readUntil(read, accept, budgetMs, stepMs);
  if (!accept(last)) {
    process.stderr.write(
      `poll: gave up after ${budgetMs}ms at ${callerOf(caller)}: last read ${shown(last)}\n`,
    );
  }
  return last;
};

/** Wait for a condition that is a gate rather than an assertion: on a timeout it names what never
 * happened, how long it waited for it and where, where the expect after it could only say "the
 * file was missing". */
export const waitFor = async (
  what: string,
  read: () => Promise<boolean>,
  budgetMs = budget(30_000),
  stepMs?: number,
): Promise<void> => {
  const caller = new Error().stack;
  if (!(await readUntil(read, Boolean, budgetMs, stepMs))) {
    throw new Error(`timed out waiting for ${what} (after ${budgetMs}ms at ${callerOf(caller)})`);
  }
};

/** Write to a stream once it has gone quiet, then wait until it has grown by `grows` more. `offset`
 * reads how far the stream has come (a terminal host's emitted byte count, which only grows); it is
 * quiet when two reads 200ms apart agree on a figure above zero. For a command typed at a shell: wait
 * for the prompt to settle, write the command, and wait past its echo and its output. The settle is
 * what makes the delta unambiguous. This waits for the stream's own counter and nothing after it: a
 * caller that then reads what a consumer made of the bytes (a screen) waits for that itself. */
export const writeOnceQuiet = async (
  offset: () => Promise<number>,
  write: () => void,
  grows: number,
  budgetMs = budget(15_000),
): Promise<void> => {
  let previous = -1;
  await waitFor(
    "the stream to go quiet",
    async () => {
      const now = await offset();
      const stable = now > 0 && now === previous;
      previous = now;
      return stable;
    },
    budgetMs,
    200,
  );
  write();
  await waitFor(`the stream to grow by ${grows}`, async () => (await offset()) >= previous + grows, budgetMs);
};
