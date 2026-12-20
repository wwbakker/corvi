import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  createOutboxDrain,
  deliverTurn,
  outboxDir,
  relayBudgetMs,
  relayGraceMs,
  retryDelayMs,
  stopNonce,
  sweepOutboxes,
} from "../src/node/turn-outbox.ts";
import { testTempDir } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";

/**
 * The turn outbox the Claude and antigravity hooks and reporters share
 * (`integrations/*\/src/node/turn-outbox.ts`, pinned identical by `relayParity.test.ts`), run
 * in-process against a fake `corvi` on PATH. The fake answers as the file `mode` says: `ok`, `down`
 * (no server: exit 3), `refuse` (an unknown subagent: exit 4) or `old` (a `corvi` that does not know
 * `--failed`: exit 2), and records every call.
 */
const root = await testTempDir("turn-outbox");
const bin = join(root, "bin");
const calls = join(root, "calls.log");
const mode = join(root, "mode");
const saved = { path: process.env.PATH, log: process.env.CORVI_LOG };

beforeAll(async () => {
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "corvi"),
    `#!/bin/sh
printf '%s\\n' "$*" >> '${calls}'
case "$(cat '${mode}' 2>/dev/null)" in
  down) echo 'no Corvi server answered' >&2; exit 3 ;;
  refuse) echo 'no such subagent' >&2; exit 4 ;;
  old) case "$3" in --failed=*) echo 'unknown option' >&2; exit 2 ;; esac ;;
esac
exit 0
`,
  );
  await chmod(join(bin, "corvi"), 0o755);
  process.env.PATH = `${bin}:${saved.path ?? ""}`;
  process.env.CORVI_LOG = join(root, "corvi.log");
});

afterEach(async () => {
  await rm(calls, { force: true });
  await rm(mode, { force: true });
});

afterAll(async () => {
  process.env.PATH = saved.path;
  if (saved.log === undefined) delete process.env.CORVI_LOG;
  else process.env.CORVI_LOG = saved.log;
  await rm(root, { recursive: true, force: true });
});

let outboxes = 0;
/** A fresh subagent outbox under its own reporters' directory. */
const freshOutbox = (): { readonly reporters: string; readonly dir: string } => {
  outboxes += 1;
  const reporters = join(root, `reporters-${outboxes}`);
  return { reporters, dir: outboxDir(reporters, "reviewer/1") };
};

const turn = (key: string): { readonly key: string; readonly args: readonly string[] } => ({
  key,
  args: ["subagent", "turn", "--subagent", "reviewer-1", "--idempotency-key", key, "--json", "--", key],
});

const callLines = async (): Promise<readonly string[]> =>
  (await readFile(calls, "utf8").catch(() => "")).split("\n").filter((line) => line !== "");

const queuedNames = async (dir: string): Promise<readonly string[]> =>
  (await readdir(dir).catch(() => [])).filter((name) => name.endsWith(".json")).sort();

test("the backoff doubles from a second to a 30s cap, jittered in its upper half", () => {
  expect(retryDelayMs(0, () => 0)).toBe(500);
  expect(retryDelayMs(0, () => 1)).toBe(1_000);
  expect(retryDelayMs(3, () => 1)).toBe(8_000);
  expect(retryDelayMs(20, () => 0)).toBe(15_000);
  expect(retryDelayMs(20, () => 1)).toBe(30_000);
});

test("the budget and the grace take an override, and fall back on an empty or invalid one", () => {
  expect(relayBudgetMs({})).toBe(15_000);
  expect(relayBudgetMs({ CORVI_RELAY_BUDGET_MS: "250" })).toBe(250);
  expect(relayBudgetMs({ CORVI_RELAY_BUDGET_MS: "" })).toBe(15_000);
  expect(relayBudgetMs({ CORVI_RELAY_BUDGET_MS: "-1" })).toBe(15_000);
  expect(relayGraceMs({})).toBe(120_000);
  expect(relayGraceMs({ CORVI_RELAY_GRACE_MS: "0" })).toBe(0);
  expect(stopNonce()).not.toBe(stopNonce());
  // A subagent id never escapes its outbox.
  expect(outboxDir("/state", "../x")).toBe("/state/outbox/___x");
});

test("a turn Corvi takes at once leaves nothing behind", async () => {
  const { dir } = freshOutbox();
  expect(await deliverTurn(dir, turn("t1"), 5_000)).toEqual({ status: "delivered" });
  expect(await callLines()).toHaveLength(1);
  expect(await queuedNames(dir)).toEqual([]);
});

test("a turn Corvi does not take in the budget waits, held from the reporter until the hook's time is up", async () => {
  const { dir } = freshOutbox();
  await writeFile(mode, "down");
  const outcome = await deliverTurn(dir, turn("t1"), 0);
  expect(outcome).toMatchObject({ status: "queued", attempts: 1 });
  expect(await queuedNames(dir)).toEqual(["t1.json"]);
  const drain = createOutboxDrain(dir, "test reporter");
  // Still the hook's: the reporter leaves it alone.
  await drain.tick();
  expect(await callLines()).toHaveLength(1);
  // Once the hook's time is up, the reporter delivers it when Corvi answers again.
  await rm(mode);
  await drain.drainUntil(Date.now() + 10_000);
  expect(await callLines()).toHaveLength(2);
  expect(await queuedNames(dir)).toEqual([]);
});

test("a turn behind older ones queues without an attempt, and the reporter sends them oldest first", async () => {
  const { dir } = freshOutbox();
  await writeFile(mode, "down");
  await deliverTurn(dir, turn("first"), 0);
  await Bun.sleep(5); // so the two turns' times differ
  expect(await deliverTurn(dir, turn("second"), 5_000)).toEqual({
    status: "queued",
    attempts: 0,
    detail: "older turns are still waiting",
  });
  expect(await callLines()).toHaveLength(1);
  await rm(mode);
  await rm(calls);
  await createOutboxDrain(dir, "test reporter").drainUntil(Date.now() + 10_000);
  expect((await callLines()).map((line) => line.split(" -- ")[1])).toEqual(["first", "second"]);
});

test("a corvi older than the plugin still gets a failed turn, without the option", async () => {
  const { dir } = freshOutbox();
  await writeFile(mode, "old");
  const args = ["subagent", "turn", "--failed=limit", "--", "--failed=said"];
  expect(await deliverTurn(dir, { key: "k", args }, 5_000)).toEqual({ status: "delivered" });
  expect(await callLines()).toEqual([
    "subagent turn --failed=limit -- --failed=said",
    "subagent turn -- --failed=said",
  ]);
  expect(await queuedNames(dir)).toEqual([]);
});

test("a refusal no retry changes is not retried, and does not hold back the turns behind it", async () => {
  const { dir } = freshOutbox();
  await writeFile(mode, "refuse");
  expect(await deliverTurn(dir, turn("refused"), 5_000)).toEqual({
    status: "refused",
    detail: "no such subagent",
  });
  expect(await callLines()).toHaveLength(1);
  expect(await queuedNames(dir)).toEqual([]);

  // Queued while the server was down, refused once it answers: dropped, and the next one goes.
  await writeFile(mode, "down");
  await deliverTurn(dir, turn("a-stale"), 0);
  await Bun.sleep(5); // so the two turns' times differ
  await deliverTurn(dir, turn("b-fine"), 0);
  await writeFile(mode, "refuse");
  const drain = createOutboxDrain(dir, "test reporter");
  await waitFor("the refused turn dropped", async () => {
    await drain.tick();
    return !(await queuedNames(dir)).includes("a-stale.json");
  });
  await rm(mode);
  await drain.drainUntil(Date.now() + 10_000);
  expect(await queuedNames(dir)).toEqual([]);
  expect(await readFile(join(root, "corvi.log"), "utf8")).toContain("dropped queued turn a-stale");
});

test("a file in the outbox that is not a turn is dropped, not retried", async () => {
  const { dir } = freshOutbox();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "null.json"), "null");
  await writeFile(join(dir, "broken.json"), "{not json");
  await writeFile(join(dir, "shape.json"), JSON.stringify({ key: "k", args: [1], at: 0 }));
  await createOutboxDrain(dir, "test reporter").tick();
  expect(await queuedNames(dir)).toEqual([]);
  expect(await callLines()).toEqual([]);
});

test("the sweep removes turns older than a day and outboxes left empty, and keeps the rest", async () => {
  const { reporters, dir } = freshOutbox();
  const other = outboxDir(reporters, "reviewer-2");
  await mkdir(dir, { recursive: true });
  await mkdir(other, { recursive: true });
  await writeFile(join(dir, "fresh.json"), "{}");
  await writeFile(join(dir, "old.json"), "{}");
  await writeFile(join(other, "old.json"), "{}");
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  await utimes(join(dir, "old.json"), twoDaysAgo, twoDaysAgo);
  await utimes(join(other, "old.json"), twoDaysAgo, twoDaysAgo);
  sweepOutboxes(reporters);
  expect(await readdir(dir)).toEqual(["fresh.json"]);
  expect(await readdir(join(reporters, "outbox"))).toEqual(["reviewer_1"]);
});
