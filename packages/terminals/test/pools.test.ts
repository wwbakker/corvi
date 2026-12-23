import { expect, test } from "bun:test";

import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { loadOf, slotsOf, type SessionFacts } from "../src/pools.ts";

const onMachine: SessionFacts["placement"] = { worker: LOCAL_WORKER, backend: "host" };
const inContainer: SessionFacts["placement"] = { worker: LOCAL_WORKER, backend: "container" };

const now = 1_000_000;
const slots = (facts: Partial<SessionFacts>): string => {
  const held = slotsOf({ kind: "agent", placement: onMachine, working: false, ...facts }, now, 60_000);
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
    slotsOf({ kind: "agent", placement: onMachine, working: false, lastWorkingAt: now - 10_000 }, now, 60_000)
      .coolingUntil,
  ).toBe(now + 50_000);
  expect(
    slotsOf({ kind: "agent", placement: onMachine, working: false, lastWorkingAt: now }, now, 0),
  ).toEqual({ total: true, active: false });
});

test("an agent that only awaits its subagents gives up its active slot at once", () => {
  expect(slots({ working: true, awaiting: true, lastWorkingAt: now })).toBe("total");
});

test("an idle shell holds nothing on a host, and its container in one", () => {
  expect(slots({ kind: "shell" })).toBe("");
  expect(slots({ kind: "shell", working: true })).toBe("total+active");
  expect(slots({ kind: "shell", placement: inContainer })).toBe("total");
  // No cooldown for a command that ended.
  expect(slots({ kind: "shell", lastWorkingAt: now })).toBe("");
  expect(slots({ kind: "run", working: true })).toBe("total+active");
});

test("what is held is counted by the kind of slot", () => {
  expect(
    loadOf([
      { total: true, active: true },
      { total: true, active: false },
      { total: false, active: false },
    ]),
  ).toEqual({ active: 1, total: 2 });
});
