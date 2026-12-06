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

/** The first stack frame outside this module: the test line that started the wait, also when it
 * came through `waitFor`. */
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

/** A value as a short, unambiguous string for a log line: a string keeps its quotes, so `"1"`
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

/** Poll until a value is what it should be. The 200ms step between reads is the one timer, shared
 * by every wait rather than repeated in each test; `budgetMs` is a failure deadline, never a guess
 * at when the fact arrives. The last value read comes back, so the expect after it can say what it
 * saw.
 *
 * A wait that runs out says so on stderr — where it was called, what it wanted and what it last
 * read — because a caller that ignores the result would otherwise wait out its whole budget and
 * still pass, which is how a wrong condition costs minutes per run without anyone seeing it. */
export const until = async <T>(
  read: () => Promise<T>,
  want: T,
  budgetMs = budget(30_000),
  stepMs = 200,
): Promise<T> => {
  // Captured up front: after the first `await` the stack no longer reaches the caller.
  const caller = new Error().stack;
  const deadline = Date.now() + budgetMs;
  let last = await read();
  while (last !== want && Date.now() < deadline) {
    await sleep(stepMs);
    last = await read();
  }
  if (last !== want) {
    process.stderr.write(
      `until: gave up after ${budgetMs}ms at ${callerOf(caller)}: wanted ${shown(want)}, last read ${shown(last)}\n`,
    );
  }
  return last;
};

/** Wait for a condition that is a gate rather than an assertion: on a timeout it names what never
 * happened and how long it waited for it, where the expect after it could only say "the file was
 * missing". */
export const waitFor = async (
  what: string,
  read: () => Promise<boolean>,
  budgetMs = budget(30_000),
): Promise<void> => {
  if (!(await until(read, true, budgetMs))) {
    throw new Error(`timed out waiting for ${what} (after ${budgetMs}ms)`);
  }
};
