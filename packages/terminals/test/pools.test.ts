import { expect, test } from "bun:test";

import type { WorkerPoolDto } from "@corvi/contracts/pools";
import { WorkerId, type RunnerTargetDto, type WorkerInfoDto } from "@corvi/contracts/runners";
import { hasRoom, isStuck, loadOf, poolOf, slotsOf, type SessionFacts } from "../src/pools.ts";

const worker = (id: string, labels: Record<string, string>, isLocal = false): WorkerInfoDto => ({
  id: WorkerId.make(id),
  name: `${id}-name`,
  local: isLocal,
  connected: true,
  labels,
  backends: ["host", "container"],
  harnesses: [],
  sessions: 0,
  differences: [],
});
const local = worker("local", { os: "linux" }, true);
const mac = worker("dev-1", { os: "darwin" });
const nas = worker("dev-2", { os: "linux" });
const workers = [local, mac, nas];

const pool = (name: string, target: RunnerTargetDto, active = 1, total = 2): WorkerPoolDto => ({
  name,
  target,
  active,
  total,
});
const host = (id: WorkerInfoDto): SessionFacts["placement"] => ({ worker: id.id, backend: "host" });
const inContainer = (container?: string): SessionFacts["placement"] => ({
  worker: local.id,
  backend: "container",
  ...(container === undefined ? {} : { container }),
});

test("a session is in the first pool of the list that matches where it runs", () => {
  const pools = [
    pool("node", { container: "workspace:node" }),
    pool("containers", { backend: "container" }),
    pool("host", { backend: "host" }),
    pool("mac", { worker: "dev-1-name" }),
    pool("linux", { selector: { os: "linux" } }),
  ];
  const nameOf = (placement: SessionFacts["placement"]): string | undefined =>
    poolOf(pools, placement, workers)?.name;
  expect(nameOf(inContainer("workspace:node"))).toBe("node");
  expect(nameOf(inContainer("workspace:java"))).toBe("containers");
  expect(nameOf(host(local))).toBe("host");
  // A pool that names no worker is this machine's, as a target that names none is.
  expect(nameOf(host(mac))).toBe("mac");
  expect(nameOf(host(nas))).toBe("linux");
  expect(poolOf([pool("mac", { worker: "dev-1" })], host(mac), workers)?.name).toBe("mac");
  expect(poolOf([pool("host", { backend: "host" })], host(mac), workers)).toBeUndefined();
  expect(poolOf([], host(local), workers)).toBeUndefined();
});

const now = 1_000_000;
const slots = (facts: Partial<SessionFacts>): string => {
  const held = slotsOf({ kind: "agent", placement: host(local), working: false, ...facts }, now, 60_000);
  return [held.total ? "total" : "", held.active ? "active" : ""].filter((one) => one !== "").join("+");
};

test("an agent holds a total slot while it lives, and an active one while it works", () => {
  expect(slots({ working: true })).toBe("total+active");
  expect(slots({})).toBe("total");
  expect(slots({ unheard: true })).toBe("total+active");
  expect(slots({ kind: "subagent", working: true })).toBe("total+active");
});

test("an agent that stopped keeps its active slot through the cooldown", () => {
  expect(slots({ lastWorkingAt: now - 59_999 })).toBe("total+active");
  expect(slots({ lastWorkingAt: now - 60_000 })).toBe("total");
  expect(
    slotsOf(
      { kind: "agent", placement: host(local), working: false, lastWorkingAt: now - 10_000 },
      now,
      60_000,
    ).coolingUntil,
  ).toBe(now + 50_000);
  expect(
    slotsOf({ kind: "agent", placement: host(local), working: false, lastWorkingAt: now }, now, 0),
  ).toEqual({ total: true, active: false });
});

test("an agent that only awaits its subagents gives up its active slot at once", () => {
  expect(slots({ working: true, awaiting: true, lastWorkingAt: now })).toBe("total");
});

test("an idle shell holds nothing on a host, and its container in one", () => {
  expect(slots({ kind: "shell" })).toBe("");
  expect(slots({ kind: "shell", working: true })).toBe("total+active");
  expect(slots({ kind: "shell", placement: inContainer() })).toBe("total");
  // No cooldown for a command that ended.
  expect(slots({ kind: "shell", lastWorkingAt: now })).toBe("");
  expect(slots({ kind: "run", working: true })).toBe("total+active");
});

test("more starts only under both limits, and a pool can be over them", () => {
  const two = pool("host", {}, 1, 2);
  expect(hasRoom(two, { active: 0, total: 1 })).toBe(true);
  expect(hasRoom(two, { active: 1, total: 1 })).toBe(false);
  expect(hasRoom(two, { active: 0, total: 2 })).toBe(false);
  expect(hasRoom(two, { active: 3, total: 5 })).toBe(false);
  expect(
    loadOf([
      { total: true, active: true },
      { total: true, active: false },
      { total: false, active: false },
    ]),
  ).toEqual({ active: 1, total: 2 });
});

test("a full pool in which something waits and nothing works cannot move by itself", () => {
  const two = pool("host", {}, 1, 2);
  expect(isStuck(two, { active: 0, total: 2 }, 1)).toBe(true);
  expect(isStuck(two, { active: 0, total: 3 }, 1)).toBe(true);
  // Nothing waits; one still works; there is a place, so the next look starts something.
  expect(isStuck(two, { active: 0, total: 2 }, 0)).toBe(false);
  expect(isStuck(two, { active: 1, total: 2 }, 1)).toBe(false);
  expect(isStuck(two, { active: 0, total: 1 }, 1)).toBe(false);
});
