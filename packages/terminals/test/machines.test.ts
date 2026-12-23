import { expect, test } from "bun:test";
import { Schema } from "effect";

import { DEFAULT_RUNS_ON, MachinePool, type MachinesSettingsDto } from "@corvi/contracts/machines";
import { LOCAL_WORKER, WorkerId } from "@corvi/contracts/runners";
import {
  cannotMove,
  hasRoomFor,
  poolNamed,
  poolOfSession,
  poolsOn,
  poolsOpenTo,
  referenceTo,
  type Machine,
} from "../src/machines.ts";

const here: Machine = { id: LOCAL_WORKER, name: "desk" };
const mbp: Machine = { id: WorkerId.make("dev-1"), name: "mbp" };
const machines = [here, mbp];
const settings: MachinesSettingsDto = {
  "dev-1": {
    pools: [
      { name: "agents", active: 4 },
      { name: "heavy", active: 1, total: 2 },
    ],
  },
};
const named = (reference: string): string | undefined => {
  const found = poolNamed(reference, machines, settings);
  return found === undefined ? undefined : referenceTo(found);
};

test("a machine nothing is kept of has one pool, without limits", () => {
  expect(poolsOn(here, settings)).toEqual([{ name: "desk" }]);
  expect(poolsOn(here, { local: { pools: [] } })).toEqual([{ name: "desk" }]);
  // What parts a machine from its pool in a reference is never in a pool's name.
  expect(poolsOn({ ...mbp, name: "a/b" }, {})).toEqual([{ name: "a-b" }]);
});

test("a reference names a machine's first pool, or one of its pools, by the machine's id or name", () => {
  expect(named("mbp")).toBe("dev-1/agents");
  expect(named("dev-1")).toBe("dev-1/agents");
  expect(named("mbp/heavy")).toBe("dev-1/heavy");
  expect(named("dev-1/heavy")).toBe("dev-1/heavy");
  expect(named("local")).toBe("local/desk");
  expect(named("mbp/none")).toBeUndefined();
  expect(named("nas")).toBeUndefined();
});

test("an id goes before a name: a machine called what another's id is does not take its work", () => {
  const impostor: Machine = { id: WorkerId.make("dev-2"), name: "dev-1" };
  expect(poolNamed("dev-1", [here, impostor, mbp], settings)?.machine).toBe(mbp);
});

test("a session is in the pool it was opened in, and in the first when that one is gone", () => {
  expect(poolOfSession(mbp, "heavy", settings).name).toBe("heavy");
  expect(poolOfSession(mbp, "removed", settings).name).toBe("agents");
  expect(poolOfSession(mbp, undefined, settings).name).toBe("agents");
});

test("a workspace may use the pools it lists, in its order, and this machine's when it says nothing", () => {
  const open = (runsOn: readonly string[]): string[] =>
    poolsOpenTo(runsOn, machines, settings).map(referenceTo);
  expect(open(DEFAULT_RUNS_ON)).toEqual(["local/desk"]);
  expect(open(["mbp/heavy", "local"])).toEqual(["dev-1/heavy", "local/desk"]);
  // The same pool under two names is one, and a machine that was removed is none.
  expect(open(["mbp", "dev-1/agents", "gone/x"])).toEqual(["dev-1/agents"]);
  expect(open([])).toEqual([]);
});

test("a limit that is not set does not hold anything up", () => {
  const load = (active: number, total: number): { active: number; total: number } => ({ active, total });
  expect(hasRoomFor({ name: "a" }, load(50, 90))).toBe(true);
  expect(hasRoomFor({ name: "a", active: 2 }, load(1, 90))).toBe(true);
  expect(hasRoomFor({ name: "a", active: 2 }, load(2, 2))).toBe(false);
  expect(hasRoomFor({ name: "a", total: 3 }, load(0, 3))).toBe(false);
  expect(cannotMove({ name: "a", total: 3 }, load(0, 3), 1)).toBe(true);
  expect(cannotMove({ name: "a", total: 3 }, load(1, 3), 1)).toBe(false);
  expect(cannotMove({ name: "a", active: 1 }, load(0, 9), 1)).toBe(false);
});

test("a pool's name has no slash and no space around it, and its limits are at least one", () => {
  const ok = Schema.is(MachinePool);
  expect(["a", "iOS builds", "heavy-2"].map((name) => ok({ name }))).toEqual([true, true, true]);
  expect(["", " a", "a ", "a/b"].map((name) => ok({ name }))).toEqual([false, false, false, false]);
  expect(ok({ name: "a", active: 0 })).toBe(false);
});
