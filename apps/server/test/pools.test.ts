import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { Deferred, Effect, Fiber, type Layer } from "effect";

import { readInstance } from "@corvi/agents/node";
import type { Change } from "@corvi/changes/record";
import { WorkerId, type RunnerTargetDto } from "@corvi/contracts/runners";
import type { MachinePoolDto, MachinesResponseDto } from "@corvi/contracts/machines";
import type { PoolStatusDto, QueuedWorkRefDto } from "@corvi/contracts/pools";
import type { RunResultDto } from "@corvi/contracts/scripts-and-prompts";
import {
  attachRemoteFiles,
  attachRemoteSessions,
  closeLocalWorker,
  detachRemoteFiles,
  detachRemoteSessions,
  listSessions,
} from "@corvi/terminals/node/workers";

import { pairingFile, servingStateDir, sharePools, type PoolsAnswered } from "@corvi/workers/node/remote";

import { changeDir, writeChange } from "../src/change/server/store.ts";
import { machinesRoutes } from "../src/machines/routes.ts";
import { forgetMachine, setMachinePools, setMachineWorkspaces } from "../src/machines/server/settings.ts";
import { readFileSync } from "../src/workspace/server/index.ts";
import { admit } from "../src/pools/server/admit.ts";
import { whileAwaiting } from "../src/pools/server/awaiting.ts";
import {
  dispatch,
  drop,
  machinesNow,
  sharePoolsNow,
  startNow,
  type Starters,
} from "../src/pools/server/dispatch.ts";
import { forgetWaiting } from "../src/pools/server/waiting.ts";
import { runScriptFor } from "../src/scripts-and-prompts/server/run.ts";
import { closeSubagent, createSubagent, startQueuedSubagent } from "../src/subagents/server/instances.ts";
import type { SubagentPresence } from "../src/subagents/server/presence.ts";
import { awaitReady, sendToSubagent } from "../src/subagents/server/turns.ts";
import { changeOwner } from "../src/terminals/server/owner.ts";
import { setStatus } from "../src/terminals/server/status.ts";
import { newWindowAsync, newWindowRunningAsync, stopHostTerminals } from "../src/terminals/server/windows.ts";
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

const onThisMachine = (pools: readonly MachinePoolDto[], settings: object = {}): void =>
  writeTestConfig({ machines: { local: { pools } }, poolCooldownSeconds: 0, ...settings });
const limits = (active: number, total: number, cooldown = 0): void =>
  onThisMachine([{ name: "host", active, total }], { poolCooldownSeconds: cooldown });
/** What a pool that is its machine's only one is called: the machine. */
const MACHINE = hostname();

const opened: string[] = [];
let count = 0;
const aChange = async (patch: Partial<Change> = {}): Promise<Change> => {
  count += 1;
  const id = `POOL-${count}`;
  const change = {
    id,
    branch: id,
    createdAt: "2026-01-01T00:00:00Z",
    checkouts: [],
    ...patch,
  } as unknown as Change;
  await runEffect(writeChange(change));
  await mkdir(changeDir(change), { recursive: true });
  opened.push(id);
  return change;
};

/** Run a script as an agent asks for it: it may wait. */
const ask = (change: Change, script = "long"): Promise<RunResultDto> =>
  runEffect(runScriptFor(change, `workspace:scripts/${script}`, undefined, undefined, true));

const machines = (): Promise<MachinesResponseDto> => runEffect(machinesNow);
const poolIn = ({ machines: [here] }: MachinesResponseDto, name?: string): PoolStatusDto =>
  here!.pools.find((one) => name === undefined || one.name === name)!;
const pool = async (name?: string): Promise<PoolStatusDto> => poolIn(await machines(), name);

const starters: Starters = {
  subagent: (item, on) => startQueuedSubagent(item.owner, item.id, on, presence.launcher),
};
/** One look at the queue, with what it started done. */
const look = (own: Starters = starters): Promise<void> => run(Effect.flatten(dispatch(own)));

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

test("without limits a script an agent asks for runs at once, however many run", async () => {
  writeTestConfig({});
  const change = await aChange();
  for (let i = 0; i < 3; i += 1) expect((await ask(change)).started).toBe(true);
  const only = await pool();
  expect(only).toMatchObject({ name: MACHINE, reference: `local/${MACHINE}`, total: 3, queue: [] });
  expect(only.activeLimit).toBeUndefined();
});

test("a run over the limit waits, and starts when a slot comes free, oldest first", async () => {
  limits(1, 1);
  const [first, second, third] = [await aChange(), await aChange(), await aChange()];
  expect(await ask(first)).toMatchObject({ started: true });
  expect(await ask(second)).toEqual({
    submitted: false,
    started: false,
    queued: { pool: MACHINE, position: 1 },
  });
  expect((await ask(third)).queued).toEqual({ pool: MACHINE, position: 2 });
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
  expect(await machines()).toMatchObject({ machines: [{ pools: [{ queue: [] }] }], unplaced: [] });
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

test("a limit that is lifted lets what waited for it start", async () => {
  limits(1, 1);
  const [first, second] = [await aChange(), await aChange()];
  await ask(first);
  await ask(second);
  writeTestConfig({});
  expect((await pool()).queue).toHaveLength(1);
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
  await run(startNow(ref(one!)));
  expect(await pool()).toMatchObject({ active: 2, queue: [{ change: third.id }] });
  // A second click finds it gone, and starts nothing.
  await expect(run(startNow(ref(one!)))).rejects.toThrow("does not wait any more");
  await run(drop(ref(other!)));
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
  expect(created).toMatchObject({ queued: { pool: MACHINE, position: 1 }, presence: "detached" });
  expect(presence.launches(change)).toBe(0);

  // Waiting for a slot is not being lost.
  const awaited = await run(awaitReady(change, { ids: [created.id], mode: "any", waitMs: 0 }));
  expect(awaited).toMatchObject({ status: "timeout", subagents: [{ queuedAt: created.queuedAt }] });

  // A message meanwhile keeps its place and opens nothing.
  const sent = await run(
    sendToSubagent(change, created.id, "And this", "orchestrator", undefined, presence.launcher, true),
  );
  expect(sent).toMatchObject({ number: 2, queued: { pool: MACHINE, position: 1 } });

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
  await run(drop({ kind: "subagent", change: change.id, id: created.id }));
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
  const read = (await (
    await callGuarded(machinesRoutes, "GET", "/api/machines")
  ).json()) as MachinesResponseDto;
  const { kind, change, id } = poolIn(read).queue[0]!;
  const dropped = await callGuarded(machinesRoutes, "POST", "/api/machines/queue/drop", {
    body: { kind, change, id },
  });
  expect(await dropped.json()).toMatchObject({ machines: [{ pools: [{ active: 1, queue: [] }] }] });
  const again = await callGuarded(machinesRoutes, "POST", "/api/machines/queue/drop", {
    body: { kind, change, id },
  });
  expect(again.status).toBe(400);
});

test("a route starts what waits now", async () => {
  limits(1, 1);
  const [first, second] = [await aChange(), await aChange()];
  await ask(first);
  await ask(second);
  const { kind, change, id } = (await pool()).queue[0]!;
  const started = await callGuarded(machinesRoutes, "POST", "/api/machines/queue/start-now", {
    body: { kind, change, id },
  });
  expect(await started.json()).toMatchObject({ machines: [{ pools: [{ active: 2, total: 2, queue: [] }] }] });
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
  attachRemoteSessions(id, { name: "broken", protocol: 1, root: "/", cliDir: "/", api: "/" }, client);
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
      const looking = yield* Effect.forkChild(Effect.flatten(dispatch(slow)));
      yield* Deferred.await(opening);
      const refused = yield* Effect.flip(drop({ kind: "subagent", change: change.id, id }));
      expect(refused.message).toContain("being started");
      // Its slot is taken while it opens.
      expect(poolIn(yield* machinesNow)).toMatchObject({ total: 1, queue: [] });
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
        expect(poolIn(yield* machinesNow)).toMatchObject({
          active: 0,
          total: 1,
          stuck: true,
        });
        yield* Effect.flatten(dispatch(starters));
        yield* Effect.flatten(dispatch(starters));
        // Asked for while it is stuck, the first answer says so already.
        const next = yield* createSubagent(change, { profile: REVIEWER, queue: true }, presence.launcher);
        expect(next.queued).toEqual({ pool: MACHINE, position: 2, stuck: true });
        return yield* awaitReady(change, { ids: [id], mode: "any", waitMs: 0 });
      }),
    ),
  );
  expect(awaited).toMatchObject({
    status: "timeout",
    subagents: [{ queued: { pool: MACHINE, position: 1, stuck: true } }],
  });
  // Between two awaits the agent works for a moment: that is not another time.
  await look();
  await run(whileAwaiting(session.id, Effect.flatten(dispatch(starters))));
  expect((await loggedKinds(change.id)).filter((kind) => kind === "pool.stuck")).toHaveLength(1);
  expect(presence.launches(change)).toBe(0);
});

test("a limit counts every workspace's work together, and the oldest starts first", async () => {
  const workspaces = [
    { id: "one", name: "One" },
    { id: "two", name: "Two" },
  ];
  onThisMachine([{ name: "host", active: 1, total: 1 }], { workspaces });
  const [first, second, third] = [
    await aChange({ workspace: "one" }),
    await aChange({ workspace: "two" }),
    await aChange({ workspace: "one" }),
  ];
  for (const { id } of workspaces) {
    const dir = join(workspaceDir(id), "scripts");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "long.script.md"), "---\nlabel: long\ntarget: new\n---\nsleep 600\n");
  }
  expect((await ask(first)).started).toBe(true);
  expect((await ask(second)).queued?.position).toBe(1);
  expect((await ask(third)).queued?.position).toBe(2);
  expect((await pool()).workspaces).toEqual(["one", "two"]);
  await end(first);
  await look();
  expect([await sessionsOf(second), await sessionsOf(third)]).toEqual([1, 0]);
});

test("two pools of one machine count apart, and what waits in one holds nothing up in the other", async () => {
  onThisMachine([{ name: "agents" }, { name: "heavy", active: 1, total: 1 }], {
    runsOn: ["local", "local/heavy"],
  });
  await writeScript("build", "sleep 600", "pool: local/heavy\n");
  const change = await aChange();
  expect((await ask(change, "build")).started).toBe(true);
  expect((await ask(change, "build")).queued).toEqual({ pool: `${MACHINE}/heavy`, position: 1 });
  expect((await ask(change)).started).toBe(true);
  expect(await pool("heavy")).toMatchObject({ total: 1, queue: [{ label: "build" }] });
  expect(await pool("agents")).toMatchObject({ total: 1, queue: [] });
  // A pool that goes leaves its sessions in the machine's first.
  onThisMachine([{ name: "agents" }]);
  expect(await pool("agents")).toMatchObject({ total: 2 });
});

test("a workspace is refused in a pool it may not use, by name", async () => {
  onThisMachine([{ name: "agents" }, { name: "heavy", active: 1 }]);
  await writeScript("build", "sleep 600", "pool: local/heavy\n");
  const change = await aChange();
  await expect(ask(change, "build")).rejects.toThrow('may not use "local/heavy"');
  onThisMachine([{ name: "agents", active: 1 }], { runsOn: [] });
  await expect(ask(change)).rejects.toThrow("this workspace may use no machine");
});

test("a machine that is away keeps its sessions in the pool they are in", async () => {
  const id = WorkerId.make("nas1");
  writeTestConfig({
    devices: [{ id, name: "nas", role: "worker", tokenHash: "x", createdAt: "2026-01-01T00:00:00Z" }],
    machines: { [id]: { pools: [{ name: "agents" }, { name: "heavy", active: 1, total: 1 }] } },
  });
  const change = await aChange();
  await ask(change);
  const [here] = (await listSessions()).filter((session) => session.alive);
  const sessions = {
    list: () =>
      Promise.resolve([{ ...here!, id: "far-session", metadata: { ...here!.metadata, pool: "heavy" } }]),
    isClosed: () => false,
    close: () => undefined,
  } as unknown as Parameters<typeof attachRemoteSessions>[2];
  attachRemoteSessions(id, { name: "nas", protocol: 1, root: "/", cliDir: "/", api: "/" }, sessions);
  try {
    const nas = (await machines()).machines.find((one) => one.id === id);
    expect(nas).toMatchObject({ connected: false, pools: [{ total: 0 }, { name: "heavy", total: 1 }] });
  } finally {
    detachRemoteSessions(id, sessions);
  }
});

test("what another Corvi holds on this machine counts, and the last place goes to one of the two", async () => {
  // This machine runs sessions for another Corvi, which holds the one place.
  await mkdir(servingStateDir(), { recursive: true });
  const pairing = pairingFile(servingStateDir());
  await writeFile(pairing, JSON.stringify({ url: "https://desk.example", token: "t" }));
  const theirs = (active: number): Promise<PoolsAnswered> =>
    sharePools("desk", { held: { host: { active, total: active } } });
  try {
    limits(1, 4);
    await runEffect(sharePoolsNow);
    // The machine has this Corvi's limits now.
    expect((await theirs(1)).pools).toEqual([{ name: "host", active: 1, total: 4 }]);
    const change = await aChange();
    expect(await ask(change)).toMatchObject({ started: false });
    expect(await pool()).toMatchObject({
      active: 1,
      total: 1,
      elsewhere: { active: 1, total: 1 },
      sessions: [],
    });
    await look();
    expect(await sessionsOf(change)).toBe(0);

    await theirs(0);
    await look();
    await waitFor("it to run", async () => (await sessionsOf(change)) === 1);
    // And theirs is refused the place while ours runs.
    await runEffect(sharePoolsNow);
    expect((await sharePools("desk", { held: {}, take: "host" })).taken).toBe(false);

    // Changed by the other, the limit is changed here.
    await sharePools("desk", { held: {}, pools: [{ name: "host", active: 3 }] });
    await runEffect(sharePoolsNow);
    expect(await pool()).toMatchObject({ activeLimit: 3 });
    expect((await pool()).totalLimit).toBeUndefined();

    // Changed in both places, by hand in the file here: this is the machine's own Corvi, so its stands.
    await sharePools("desk", { held: {}, pools: [{ name: "host", active: 9 }] });
    limits(2, 4);
    await runEffect(sharePoolsNow);
    expect(await pool()).toMatchObject({ activeLimit: 2, totalLimit: 4 });
    expect((await theirs(0)).pools).toEqual([{ name: "host", active: 2, total: 4 }]);
  } finally {
    await rm(pairing, { force: true });
  }
});

test("a count begun before a place was taken does not give it away again", async () => {
  await mkdir(servingStateDir(), { recursive: true });
  const pairing = pairingFile(servingStateDir());
  await writeFile(pairing, JSON.stringify({ url: "https://desk.example", token: "t" }));
  // A machine whose first list takes as long as the test says.
  const id = WorkerId.make("slow");
  const asked = Promise.withResolvers<void>();
  const goOn = Promise.withResolvers<void>();
  let first = true;
  const client = {
    list: async () => {
      if (!first) return [];
      first = false;
      asked.resolve();
      await goOn.promise;
      return [];
    },
    isClosed: () => false,
    close: () => undefined,
  } as unknown as Parameters<typeof attachRemoteSessions>[2];
  try {
    limits(1, 4);
    await runEffect(sharePoolsNow);
    attachRemoteSessions(id, { name: "slow", protocol: 1, root: "/", cliDir: "/", api: "/" }, client);
    const counted = runEffect(sharePoolsNow);
    await asked.promise;
    const change = await aChange();
    const started = ask(change);
    // Time to take the place, were it free to.
    await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 1_500))]);
    goOn.resolve();
    await counted;
    expect(await started).toMatchObject({ started: true });
    expect((await sharePools("desk", { held: {}, take: "host" })).taken).toBe(false);
  } finally {
    goOn.resolve();
    detachRemoteSessions(id, client);
    await rm(pairing, { force: true });
  }
});

test.each([
  ["a limit", { active: 1 }],
  ["no limit", {}],
])("work for a machine that is away waits, with the reason (%s)", async (_, limit) => {
  writeTestConfig({
    devices: [{ id: "nas1", name: "nas", role: "worker", tokenHash: "x", createdAt: "2026-01-01T00:00:00Z" }],
    machines: { nas1: { pools: [{ name: "nas", ...limit }] } },
    runsOn: ["local", "nas"],
  });
  await writeScript("there", "sleep 600", "pool: nas\n");
  const change = await aChange();
  const problem = '"nas" cannot be reached now';
  expect(await ask(change, "there")).toMatchObject({
    started: false,
    queued: { pool: "nas", position: 1, problem },
  });
  const subagent = await run(
    createSubagent(change, { profile: REVIEWER, queue: true, runner: { pool: "nas" } }, presence.launcher),
  );
  expect(subagent).toMatchObject({ queued: { pool: "nas", position: 2, problem } });
  await look();
  const nas = (await machines()).machines.find((one) => one.name === "nas");
  expect(nas?.pools[0]).toMatchObject({ stuck: false, queue: [{ problem }, { problem }] });
  expect([await sessionsOf(change), presence.launches(change)]).toEqual([0, 0]);
  // An agent that can never run on another machine is refused, not kept waiting for it.
  const never = admit(
    change,
    { runner: { pool: "nas" }, agentOn: "only-here" },
    () => Effect.succeed("started"),
    () => Effect.succeed("waits"),
  );
  await expect(runEffect(never)).rejects.toThrow("cannot give them to another machine");
  // What is asked for here goes on meanwhile.
  expect(await ask(change)).toMatchObject({ started: true });
});

test("a workspace without a list of its own keeps none when a pool or a machine goes", async () => {
  const mac = { id: "mac1", name: "mac", role: "worker", tokenHash: "x", createdAt: "2026-01-01T00:00:00Z" };
  writeTestConfig({
    devices: [mac],
    machines: { mac1: { pools: [{ name: "agents" }, { name: "heavy" }] } },
    runsOn: ["local", "mac1/heavy"],
    workspaces: [
      { id: "follows", name: "Follows" },
      { id: "own", name: "Own", settings: { runsOn: ["mac1/heavy"] } },
    ],
  });
  const lists = (): unknown => {
    const file = readFileSync();
    return [file.runsOn, ...(file.workspaces ?? []).map((one) => one.settings?.runsOn)];
  };
  await runEffect(setMachinePools("mac1", [{ name: "agents" }]));
  expect(lists()).toEqual([["local", "mac1"], undefined, ["mac1"]]);
  // Chosen for it alone, it has its own.
  await runEffect(setMachineWorkspaces("mac1", ["own"]));
  expect(lists()).toEqual([["local", "mac1"], ["local"], ["mac1"]]);
  await runEffect(setMachineWorkspaces("mac1", ["own", "follows"]));
  await runEffect(forgetMachine({ id: WorkerId.make("mac1"), name: "mac" }));
  expect(lists()).toEqual([["local"], ["local"], []]);
});

test("a machine that cannot say what else runs there is said to count this Corvi's work alone", async () => {
  const id = WorkerId.make("old1");
  writeTestConfig({
    devices: [{ id, name: "old", role: "worker", tokenHash: "x", createdAt: "2026-01-01T00:00:00Z" }],
  });
  let answers = false;
  const files = {
    call: (type: string) =>
      type === "pools" && answers
        ? Promise.resolve({ others: {}, taken: false })
        : Promise.reject(new Error(`unknown request "${type}"`)),
    isClosed: () => false,
    close: () => undefined,
  } as unknown as Parameters<typeof attachRemoteFiles>[2];
  const sessions = {
    list: () => Promise.resolve([]),
    describe: () => Promise.resolve({ worker: { backends: ["host"] } }),
    isClosed: () => false,
    close: () => undefined,
  } as unknown as Parameters<typeof attachRemoteSessions>[2];
  const facts = { name: "old", protocol: 1, root: "/", cliDir: "/", api: "/" };
  attachRemoteSessions(id, facts, sessions);
  attachRemoteFiles(id, facts, files);
  const said = async (): Promise<readonly string[]> =>
    (await machines()).machines.find((one) => one.id === id)?.differences ?? [];
  try {
    expect(await said()).toEqual(["Its limits count only this Corvi's work now: update Corvi there."]);
    answers = true;
    expect(await said()).toEqual([]);
  } finally {
    detachRemoteSessions(id, sessions);
    detachRemoteFiles(id, files);
  }
});
