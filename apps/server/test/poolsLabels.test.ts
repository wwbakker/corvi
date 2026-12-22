import { afterAll, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import type { Change } from "@corvi/changes/record";
import type { PoolsResponseDto } from "@corvi/contracts/pools";
import { WorkerId } from "@corvi/contracts/runners";
import {
  attachRemoteFiles,
  attachRemoteSessions,
  closeLocalWorker,
  detachRemoteFiles,
  detachRemoteSessions,
  listSessions,
  workerRunning,
} from "@corvi/terminals/node/workers";

import { changeDir, writeChange } from "../src/change/server/store.ts";
import { dispatchIn, poolsOf } from "../src/pools/server/dispatch.ts";
import { queueRun } from "../src/pools/server/waiting.ts";
import { SubagentPresenceLive } from "../src/subagents/server/presence.ts";
import { changeOwner } from "../src/terminals/server/owner.ts";
import { workerInfos } from "../src/terminals/server/workerInfos.ts";
import { stopHostTerminals } from "../src/terminals/server/windows.ts";
import { workspaceById } from "../src/workspace/server/index.ts";
import { rememberEnv, runEffect, useOwnChangeRoot, useOwnConfig, writeTestConfig } from "./helpers.ts";
import { workspaceDir } from "./subagentFixtures.ts";

/**
 * Pools over labels when a worker cannot say its labels: this machine's before it runs, and a paired
 * one whose sessions are listed while it cannot be described. Neither may read as "in no pool".
 */
const restoreEnv = rememberEnv("CORVI_HOST_RUNTIME", "CORVI_ROOT", "CORVI_ARCHIVE_ROOT", "CORVI_CONFIG");
process.env.CORVI_HOST_RUNTIME = "node";
const tmp = await useOwnChangeRoot("pools-labels");
await useOwnConfig("pools-labels-config");
const scripts = join(workspaceDir(), "scripts");
await mkdir(scripts, { recursive: true });
await writeFile(join(scripts, "long.script.md"), "---\nlabel: long\ntarget: new\n---\nsleep 600\n");

const aChange = async (id: string): Promise<Change> => {
  const change = { id, branch: id, createdAt: "2026-01-01T00:00:00Z", checkouts: [] } as unknown as Change;
  await runEffect(writeChange(change));
  await mkdir(changeDir(change), { recursive: true });
  return change;
};
const changes = [await aChange("LABEL-1"), await aChange("LABEL-2")];

afterAll(async () => {
  for (const { id } of changes) await stopHostTerminals(changeOwner(id));
  await closeLocalWorker();
  await rm(tmp, { recursive: true, force: true });
  restoreEnv();
});

test("after a restart a label pool holds, though this machine's worker does not run yet", async () => {
  writeTestConfig({
    pools: [{ name: "here", target: { selector: { os: process.platform } }, active: 1, total: 1 }],
  });
  for (const change of changes)
    await runEffect(queueRun(change, { key: "workspace:scripts/long", label: "long", runner: {} }));
  expect(workerRunning(WorkerId.make("local"))).toBe(false);
  await runEffect(Effect.provide(Effect.flatten(dispatchIn(workspaceById())), SubagentPresenceLive));
  expect((await listSessions()).filter((session) => session.alive)).toHaveLength(1);
  expect((await runEffect(poolsOf(workspaceById()))).pools[0]).toMatchObject({
    total: 1,
    queue: [{ change: "LABEL-2" }],
  });
});

test("a paired worker's sessions stay in their pool while it cannot be described", async () => {
  const id = WorkerId.make("nas1");
  writeTestConfig({
    devices: [{ id, name: "nas", role: "worker", tokenHash: "x", createdAt: "2026-01-01T00:00:00Z" }],
    pools: [{ name: "nas", target: { selector: { os: "plan9" } }, active: 1, total: 1 }],
  });
  const [here] = (await listSessions()).filter((session) => session.alive);
  const facts = { name: "nas", labels: { room: "attic" }, protocol: 1, root: "/", cliDir: "/", api: "/" };
  const sessions = {
    list: () => Promise.resolve([{ ...here!, id: "far-session" }]),
    describe: () =>
      Promise.resolve({ owner: { protocol: 1 }, worker: { labels: { os: "plan9" }, backends: ["host"] } }),
    isClosed: () => false,
    close: () => undefined,
  } as unknown as Parameters<typeof attachRemoteSessions>[2];
  const files = {
    call: () => Promise.reject(new Error("no programs here")),
    isClosed: () => false,
    close: () => undefined,
  } as unknown as Parameters<typeof attachRemoteFiles>[2];
  const read = (): Promise<PoolsResponseDto> => runEffect(poolsOf(workspaceById()));

  // Only one of its connections is back: what it was started with is known, what it is is not.
  attachRemoteSessions(id, facts, sessions);
  await expect(read()).rejects.toThrow("has not said its labels");
  // Described once, it keeps its labels when that connection goes again.
  attachRemoteFiles(id, facts, files);
  expect((await read()).pools[0]).toMatchObject({ total: 1 });
  detachRemoteFiles(id, files);
  expect((await workerInfos()).find((one) => one.id === id)).toMatchObject({
    connected: false,
    labels: { os: "plan9", room: "attic" },
  });
  expect((await read()).pools[0]).toMatchObject({ total: 1 });
  detachRemoteSessions(id, sessions);
});
