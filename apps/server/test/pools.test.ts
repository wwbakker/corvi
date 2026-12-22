import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Deferred, Effect, Fiber, type Layer } from "effect";

import { readInstance } from "@corvi/agents/node";
import type { Change } from "@corvi/changes/record";
import { WorkerId, type RunnerTargetDto } from "@corvi/contracts/runners";
import type { PoolsResponseDto, PoolStatusDto, QueuedWorkRefDto } from "@corvi/contracts/pools";
import type { RunResultDto } from "@corvi/contracts/scripts-and-prompts";
import {
  attachRemoteSessions,
  closeLocalWorker,
  detachRemoteSessions,
  listSessions,
} from "@corvi/terminals/node/workers";

import { changeDir, writeChange } from "../src/change/server/store.ts";
import { poolsRoutes } from "../src/pools/routes.ts";
import { whileAwaiting } from "../src/pools/server/awaiting.ts";
import { dispatchIn, drop, poolsOf, startNow, type Starters } from "../src/pools/server/dispatch.ts";
import { forgetWaiting } from "../src/pools/server/waiting.ts";
import { runScriptFor } from "../src/scripts-and-prompts/server/run.ts";
import { closeSubagent, createSubagent, startQueuedSubagent } from "../src/subagents/server/instances.ts";
import type { SubagentPresence } from "../src/subagents/server/presence.ts";
import { awaitReady, sendToSubagent } from "../src/subagents/server/turns.ts";
import { changeOwner } from "../src/terminals/server/owner.ts";
import { setStatus } from "../src/terminals/server/status.ts";
import { newWindowAsync, newWindowRunningAsync, stopHostTerminals } from "../src/terminals/server/windows.ts";
import { workspaceById } from "../src/workspace/server/index.ts";
import {
  callGuarded,
  loggedKinds,
  rememberEnv,
  runEffect,
  useOwnChangeRoot,
  useOwnConfig,
  waitFor,
  writeTestConfig,
} from "./helpers.ts";
import { installReviewer, REVIEWER, scriptedPresence, workspaceDir } from "./subagentFixtures.ts";

/**
 * Pools and their queue, over a real worker: what holds a slot is read from its live sessions, so the
 * end of a run, or an agent that stops, is what lets the next one in.
 */
const restoreEnv = rememberEnv("CORVI_HOST_RUNTIME", "CORVI_ROOT", "CORVI_ARCHIVE_ROOT", "CORVI_CONFIG");
process.env.CORVI_HOST_RUNTIME = "node";
const tmp = await useOwnChangeRoot("pools");
await useOwnConfig("pools-config");
await installReviewer();
const scripts = join(workspaceDir(), "scripts");
await mkdir(scripts, { recursive: true });
const writeScript = (id: string, command: string, front = ""): Promise<void> =>
  writeFile(join(scripts, `${id}.script.md`), `---\nlabel: ${id}\ntarget: new\n${front}---\n${command}\n`);
await writeScript("long", "sleep 600");
await writeScript("away", "sleep 600", "backend: container\ncontainer: nowhere\n");

const presence = scriptedPresence();
const run = <A, E>(effect: Effect.Effect<A, E, SubagentPresence>): Promise<A> =>
  runEffect(Effect.provide(effect, presence.layer as Layer.Layer<SubagentPresence>));

const limits = (active: number, total: number, cooldown = 0): void =>
  writeTestConfig({
    pools: [{ name: "host", target: { backend: "host" }, active, total }],
    poolCooldownSeconds: cooldown,
  });

const opened: string[] = [];
let count = 0;
const aChange = async (): Promise<Change> => {
  count += 1;
  const id = `POOL-${count}`;
  const change = { id, branch: id, createdAt: "2026-01-01T00:00:00Z", checkouts: [] } as unknown as Change;
  await runEffect(writeChange(change));
  await mkdir(changeDir(change), { recursive: true });
  opened.push(id);
  return change;
};

/** Run a script as an agent asks for it: it may wait. */
const ask = (change: Change, script = "long"): Promise<RunResultDto> =>
  runEffect(runScriptFor(change, `workspace:scripts/${script}`, undefined, undefined, true));

const pools = (): Promise<PoolsResponseDto> => runEffect(poolsOf(workspaceById()));
const pool = async (): Promise<PoolStatusDto> => (await pools()).pools[0]!;

const starters: Starters = {
  subagent: (item, on) => startQueuedSubagent(item.owner, item.id, on, presence.launcher),
};
/** One look at the queue, with what it started done. */
const look = (own: Starters = starters): Promise<void> =>
  run(Effect.flatten(dispatchIn(workspaceById(), own)));

const end = async (change: Change): Promise<void> => {
  await stopHostTerminals(changeOwner(change.id));
  await waitFor(
    "its sessions to end",
    async () =>
      !(await listSessions()).some((session) => session.alive && session.metadata?.change === change.id),
  );
};

const sessionsOf = async (change: Change): Promise<number> =>
  (await listSessions()).filter((session) => session.alive && session.metadata?.change === change.id).length;

afterEach(async () => {
  for (const id of opened.splice(0)) {
    await runEffect(forgetWaiting(id));
    await stopHostTerminals(changeOwner(id));
  }
});
afterAll(async () => {
  await closeLocalWorker();
  await rm(tmp, { recursive: true, force: true });
  restoreEnv();
});

test("without pools a script an agent asks for runs at once, however many run", async () => {
  writeTestConfig({});
  const change = await aChange();
  for (let i = 0; i < 3; i += 1) expect((await ask(change)).started).toBe(true);
  expect(await pools()).toMatchObject({ pools: [], unplaced: [] });
});

test("a run over the limit waits, and starts when a slot comes free, oldest first", async () => {
  limits(1, 1);
  const [first, second, third] = [await aChange(), await aChange(), await aChange()];
  expect(await ask(first)).toMatchObject({ started: true });
  expect(await ask(second)).toEqual({
    submitted: false,
    started: false,
    queued: { pool: "host", position: 1 },
  });
  expect((await ask(third)).queued).toEqual({ pool: "host", position: 2 });
  await look();
  expect(await pool()).toMatchObject({
    active: 1,
    total: 1,
    sessions: [{ change: first.id, kind: "run", active: true }],
    queue: [{ change: second.id }, { change: third.id }],
  });

  await end(first);
  // One that asks now does not overtake those that wait.
  const late = await aChange();
  expect((await ask(late)).queued?.position).toBe(3);
  await look();
  expect((await pool()).sessions.map((session) => session.change)).toEqual([second.id]);
  expect((await pool()).queue.map((item) => item.change)).toEqual([third.id, late.id]);
});

test("two that ask together cannot both take the last slot", async () => {
  limits(1, 1);
  const changes = [await aChange(), await aChange(), await aChange()];
  const answers = await Promise.all(changes.map((change) => ask(change)));
  expect(answers.filter((answer) => answer.started)).toHaveLength(1);
  expect(answers.flatMap((answer) => answer.queued?.position ?? []).sort()).toEqual([1, 2]);
});

test("what a person asks for never waits, and counts", async () => {
  limits(1, 1);
  const change = await aChange();
  await ask(change);
  expect((await runEffect(runScriptFor(change, "workspace:scripts/long"))).started).toBe(true);
  expect(await pool()).toMatchObject({ active: 2, total: 2 });
});

test("an idle shell holds no slot", async () => {
  limits(1, 1);
  const change = await aChange();
  await newWindowAsync(changeOwner(change.id), changeDir(change));
  await waitFor("the shell to be at its prompt", async () => (await pool()).total === 0);
  expect((await ask(change)).started).toBe(true);
});

test("an agent gives its active slot up after its cooldown, or while it waits for its subagents", async () => {
  limits(1, 5);
  const change = await aChange();
  await newWindowRunningAsync(changeOwner(change.id), changeDir(change), "sleep 600", {
    keepOpen: false,
    agent: "claude",
  });
  const session = (await listSessions()).find((one) => one.alive && one.metadata?.change === change.id)!;
  // Just opened, and not heard from: it is about to work.
  expect(await pool()).toMatchObject({ active: 1, sessions: [{ kind: "agent" }] });

  setStatus(session.id, session.incarnation, { state: "working", at: new Date().toISOString() });
  expect((await pool()).active).toBe(1);
  await runEffect(
    whileAwaiting(
      session.id,
      Effect.promise(async () => expect(await pool()).toMatchObject({ active: 0, total: 1 })),
    ),
  );
  expect((await pool()).active).toBe(1);

  setStatus(session.id, session.incarnation, { state: "waiting", at: new Date().toISOString() });
  expect(await pool()).toMatchObject({ active: 0, total: 1 });
  limits(1, 5, 600);
  const cooling = await pool();
  expect(cooling.active).toBe(1);
  expect(cooling.sessions[0]?.coolingUntil).toBeDefined();
});

test("a script that cannot run where it asks is refused, not queued", async () => {
  limits(1, 1);
  const change = await aChange();
  await ask(change);
  await expect(ask(change, "away")).rejects.toThrow();
  expect(await pools()).toMatchObject({ pools: [{ queue: [] }], unplaced: [] });
});

test("a queued run whose script is gone by its turn is out of the queue, with an event", async () => {
  limits(1, 1);
  const [first, second] = [await aChange(), await aChange()];
  await writeScript("brief", "sleep 600");
  await ask(first);
  await ask(second, "brief");
  await rm(join(scripts, "brief.script.md"));
  await end(first);
  await look();
  expect((await pool()).queue).toEqual([]);
  expect(await loggedKinds(second.id)).toContain("work.failed");
});

test("a pool taken out of the settings lets what waited in it start", async () => {
  limits(1, 1);
  const [first, second] = [await aChange(), await aChange()];
  await ask(first);
  await ask(second);
  writeTestConfig({});
  expect((await pools()).unplaced).toHaveLength(1);
  await look();
  expect(await sessionsOf(second)).toBe(1);
});

test("a person starts what waits now, or drops it", async () => {
  limits(1, 1);
  const [first, second, third] = [await aChange(), await aChange(), await aChange()];
  await ask(first);
  await ask(second);
  await ask(third);
  const [one, other] = (await pool()).queue;
  const ref = ({ kind, change, id }: QueuedWorkRefDto): QueuedWorkRefDto => ({ kind, change, id });
  await run(startNow(workspaceById(), ref(one!)));
  expect(await pool()).toMatchObject({ active: 2, queue: [{ change: third.id }] });
  // A second click finds it gone, and starts nothing.
  await expect(run(startNow(workspaceById(), ref(one!)))).rejects.toThrow("does not wait any more");
  await run(drop(workspaceById(), ref(other!)));
  expect((await pool()).queue).toEqual([]);
  expect(await sessionsOf(third)).toBe(0);
});

test("a change that ends takes what it had waiting with it", async () => {
  limits(1, 1);
  const [first, second] = [await aChange(), await aChange()];
  await ask(first);
  await ask(second);
  await runEffect(forgetWaiting(second.id));
  expect(JSON.parse(await readFile(join(changeDir(second), "queued-runs.json"), "utf8"))).toEqual({
    runs: [],
  });
  expect((await pool()).queue).toEqual([]);
});

test("a subagent over the limit is made, waits, and is awaited through its start", async () => {
  limits(1, 1);
  const [first, change] = [await aChange(), await aChange()];
  await ask(first);
  const created = await run(
    createSubagent(change, { profile: REVIEWER, prompt: "Look", queue: true }, presence.launcher),
  );
  expect(created).toMatchObject({ queued: { pool: "host", position: 1 }, presence: "detached" });
  expect(presence.launches(change)).toBe(0);

  // Waiting for a slot is not being lost.
  const awaited = await run(awaitReady(change, { ids: [created.id], mode: "any", waitMs: 0 }));
  expect(awaited).toMatchObject({ status: "timeout", subagents: [{ queuedAt: created.queuedAt }] });

  // A message meanwhile keeps its place and opens nothing.
  const sent = await run(
    sendToSubagent(change, created.id, "And this", "orchestrator", undefined, presence.launcher, true),
  );
  expect(sent).toMatchObject({ number: 2, queued: { pool: "host", position: 1 } });

  await end(first);
  await look();
  expect(presence.launches(change)).toBe(1);
  const record = await runEffect(readInstance(changeDir(change), created.id));
  expect(record?.queuedAt).toBeUndefined();
  await look();
  expect(presence.launches(change)).toBe(1);
});

test("a subagent that cannot start keeps its place and its reason, and holds up nobody", async () => {
  limits(1, 1);
  const [first, change, other] = [await aChange(), await aChange(), await aChange()];
  await ask(first);
  await run(createSubagent(change, { profile: REVIEWER, queue: true }, presence.launcher));
  await ask(other);
  await end(first);
  const failing = {
    subagent: (_item: unknown, _on: RunnerTargetDto) => Effect.fail({ message: "its program is gone" }),
  };
  await look(failing);
  expect((await pool()).queue[0]).toMatchObject({ kind: "subagent", problem: "its program is gone" });
  await look(failing);
  expect(await sessionsOf(other)).toBe(1);
});

test("a dropped subagent is closed with its message, which sending or opening still delivers", async () => {
  limits(1, 1);
  const [first, change] = [await aChange(), await aChange()];
  await ask(first);
  const created = await run(createSubagent(change, { profile: REVIEWER, queue: true }, presence.launcher));
  await run(drop(workspaceById(), { kind: "subagent", change: change.id, id: created.id }));
  const awaited = await run(awaitReady(change, { ids: [created.id], mode: "any", waitMs: 0 }));
  expect(awaited.status).toBe("lost");
  // The page's message opens it at once, full or not.
  await run(sendToSubagent(change, created.id, "Go", "user", undefined, presence.launcher));
  expect(presence.launches(change)).toBe(1);
});

test("the routes answer the pools and act on what waits", async () => {
  limits(1, 1);
  const [first, second] = [await aChange(), await aChange()];
  await ask(first);
  await ask(second);
  const read = (await (await callGuarded(poolsRoutes, "GET", "/api/pools")).json()) as PoolsResponseDto;
  const { kind, change, id } = read.pools[0]!.queue[0]!;
  const dropped = await callGuarded(poolsRoutes, "POST", "/api/pools/drop", { body: { kind, change, id } });
  expect(await dropped.json()).toMatchObject({ pools: [{ active: 1, queue: [] }] });
  const again = await callGuarded(poolsRoutes, "POST", "/api/pools/drop", { body: { kind, change, id } });
  expect(again.status).toBe(400);
});

test("a route starts what waits now", async () => {
  limits(1, 1);
  const [first, second] = [await aChange(), await aChange()];
  await ask(first);
  await ask(second);
  const { kind, change, id } = (await pool()).queue[0]!;
  const started = await callGuarded(poolsRoutes, "POST", "/api/pools/start-now", {
    body: { kind, change, id },
  });
  expect(await started.json()).toMatchObject({ pools: [{ active: 2, total: 2, queue: [] }] });
  expect(await sessionsOf(second)).toBe(1);
});

test("subagents and scripts wait in one queue, kept on disk, and each starts once", async () => {
  limits(1, 1);
  const [first, second, third] = [await aChange(), await aChange(), await aChange()];
  await ask(first);
  await run(createSubagent(second, { profile: REVIEWER, queue: true }, presence.launcher));
  await ask(third);
  expect((await pool()).queue.map(({ kind }) => kind)).toEqual(["subagent", "script"]);

  await end(first);
  await look();
  expect([presence.launches(second), await sessionsOf(third)]).toEqual([1, 0]);
  // The scripted subagent has no session on the worker, so its slot is free again.
  await look();
  await look();
  expect([presence.launches(second), await sessionsOf(third)]).toEqual([1, 1]);
});

test("sessions that cannot be read are not an empty pool: nothing starts, and what waits stays", async () => {
  limits(1, 1);
  const [first, second] = [await aChange(), await aChange()];
  await ask(first);
  await ask(second);
  await end(first);
  const id = WorkerId.make("broken");
  const client = {
    list: () => Promise.reject(new Error("it does not answer")),
    isClosed: () => false,
    close: () => undefined,
  } as unknown as Parameters<typeof attachRemoteSessions>[2];
  attachRemoteSessions(
    id,
    { name: "broken", labels: {}, protocol: 1, root: "/", cliDir: "/", api: "/" },
    client,
  );
  try {
    await expect(look()).rejects.toThrow("could not be read");
    await expect(ask(first)).rejects.toThrow("could not be read");
  } finally {
    detachRemoteSessions(id, client);
  }
  expect([await sessionsOf(first), await sessionsOf(second)]).toEqual([0, 0]);
  expect((await pool()).queue).toHaveLength(1);
  await look();
  expect(await sessionsOf(second)).toBe(1);
});

test("what is being started cannot be dropped, and a close meanwhile closes it once it is open", async () => {
  limits(1, 1);
  const [first, change] = [await aChange(), await aChange()];
  await ask(first);
  const { id } = await run(createSubagent(change, { profile: REVIEWER, queue: true }, presence.launcher));
  await end(first);
  await run(
    Effect.gen(function* () {
      const [opening, goOn] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
      const slow: Starters = {
        subagent: (item, on) =>
          startQueuedSubagent(item.owner, item.id, on, (...asked) =>
            Deferred.succeed(opening, undefined).pipe(
              Effect.andThen(Deferred.await(goOn)),
              Effect.andThen(presence.launcher(...asked)),
            ),
          ),
      };
      const looking = yield* Effect.forkChild(Effect.flatten(dispatchIn(workspaceById(), slow)));
      yield* Deferred.await(opening);
      const refused = yield* Effect.flip(drop(workspaceById(), { kind: "subagent", change: change.id, id }));
      expect(refused.message).toContain("being started");
      // Its slot is taken while it opens.
      expect((yield* poolsOf(workspaceById())).pools[0]).toMatchObject({ total: 1, queue: [] });
      const closing = yield* Effect.forkChild(closeSubagent(change, id));
      yield* Deferred.succeed(goOn, undefined);
      yield* Fiber.join(looking);
      yield* Fiber.join(closing);
    }),
  );
  const record = await runEffect(readInstance(changeDir(change), id));
  expect(record?.log.map(({ kind }) => kind).slice(-2)).toEqual(["opened", "closed"]);
  expect(record?.window).toBeUndefined();
});

test("a pool that only holds agents waiting for what it queues says so, once", async () => {
  limits(1, 1);
  const change = await aChange();
  await newWindowRunningAsync(changeOwner(change.id), changeDir(change), "sleep 600", {
    keepOpen: false,
    agent: "claude",
  });
  const session = (await listSessions()).find((one) => one.alive && one.metadata?.change === change.id)!;
  setStatus(session.id, session.incarnation, { state: "working", at: new Date().toISOString() });
  const { id } = await run(createSubagent(change, { profile: REVIEWER, queue: true }, presence.launcher));
  // Its agent works, so it may still end something.
  await look();
  expect(await pool()).toMatchObject({ active: 1, stuck: false });

  const awaited = await run(
    whileAwaiting(
      session.id,
      Effect.gen(function* () {
        expect((yield* poolsOf(workspaceById())).pools[0]).toMatchObject({
          active: 0,
          total: 1,
          stuck: true,
        });
        yield* Effect.flatten(dispatchIn(workspaceById(), starters));
        yield* Effect.flatten(dispatchIn(workspaceById(), starters));
        // Asked for while it is stuck, the first answer says so already.
        const next = yield* createSubagent(change, { profile: REVIEWER, queue: true }, presence.launcher);
        expect(next.queued).toEqual({ pool: "host", position: 2, stuck: true });
        return yield* awaitReady(change, { ids: [id], mode: "any", waitMs: 0 });
      }),
    ),
  );
  expect(awaited).toMatchObject({
    status: "timeout",
    subagents: [{ queued: { pool: "host", position: 1, stuck: true } }],
  });
  // Between two awaits the agent works for a moment: that is not another time.
  await look();
  await run(whileAwaiting(session.id, Effect.flatten(dispatchIn(workspaceById(), starters))));
  expect((await loggedKinds(change.id)).filter((kind) => kind === "pool.stuck")).toHaveLength(1);
  expect(presence.launches(change)).toBe(0);
});
