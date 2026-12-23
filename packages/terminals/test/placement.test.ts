import { expect, test } from "bun:test";

import { mergeTargets, WorkerId, type RunnerTargetDto, type WorkerInfoDto } from "@corvi/contracts/runners";
import { place, targetOf, type PlacementInput, type PlacementResult } from "../src/placement.ts";

/**
 * Where a session runs, and every way it is refused. The scheduler never falls back: each refusal
 * here is a session that would otherwise have run somewhere it was not asked to.
 */

const worker = (patch: Partial<Omit<WorkerInfoDto, "id">> & { readonly id: string }): WorkerInfoDto => ({
  name: patch.id,
  local: false,
  connected: true,
  backends: ["host"],
  harnesses: [],
  sessions: 0,
  differences: [],
  ...patch,
  id: WorkerId.make(patch.id),
});

const local = worker({ id: "local", local: true, backends: ["host", "container"] });
const mac = worker({ id: "mac" });

const input = (target: RunnerTargetDto, patch: Partial<PlacementInput> = {}): PlacementInput => ({
  target,
  checkouts: [{ name: "repo", selfContained: true }],
  workers: [local, mac],
  containerProfiles: ["node"],
  machines: { mac: { pools: [{ name: "agents" }, { name: "heavy", active: 1 }] } },
  runsOn: ["local", "mac", "mac/heavy"],
  ...patch,
});

const placed = (target: RunnerTargetDto, patch: Partial<PlacementInput> = {}): unknown => {
  const result = place(input(target, patch));
  return result._tag === "Placed" ? result.placement : result.refusal.reason;
};

test("nothing asked for is the first pool the workspace may use, directly on the machine", () => {
  expect(placed({})).toEqual({ worker: "local", pool: "local", backend: "host" });
  expect(placed({}, { runsOn: ["mac/heavy", "local"] })).toEqual({
    worker: "mac",
    pool: "heavy",
    backend: "host",
  });
});

test("a pool is found by its machine and its name, and a container by its profile", () => {
  expect(placed({ pool: "mac" })).toEqual({ worker: "mac", pool: "agents", backend: "host" });
  expect(placed({ pool: "mac/heavy" })).toEqual({ worker: "mac", pool: "heavy", backend: "host" });
  // A profile is a container; none named is Corvi's own, which needs no definition.
  expect(placed({ container: "node" })).toMatchObject({ backend: "container", container: "node" });
  expect(placed({ backend: "container" })).toMatchObject({ backend: "container", container: "default" });
});

test("a pool nobody has, or on a machine that cannot be reached, is refused", () => {
  expect(placed({ pool: "nas" })).toBe("NoMatchingWorker");
  expect(placed({ pool: "mac/none" })).toBe("NoMatchingWorker");
  const away = { workers: [local, { ...mac, connected: false }] };
  expect(placed({ pool: "mac" }, away)).toBe("NoMatchingWorker");
  // The workspace's next pool is not where it then goes.
  expect(placed({}, { ...away, runsOn: ["mac", "local"] })).toBe("NoMatchingWorker");
});

test("what could run on a machine that is away says where, and what never can does not", () => {
  const away = { workers: [local, { ...mac, connected: false, backends: [] }] };
  const asked = (target: RunnerTargetDto, more: Partial<PlacementInput> = {}): PlacementResult =>
    place(input(target, { ...away, ...more }));
  expect(asked({ pool: "mac/heavy" })).toMatchObject({ away: { worker: "mac", pool: "heavy" } });
  const tied = asked({ pool: "mac" }, { checkouts: [{ name: "api", selfContained: false }] });
  expect(tied).toMatchObject({ refusal: { reason: "CheckoutIncompatibleWithRunner" } });
  expect(tied).not.toHaveProperty("away");
});

test("a pool the workspace may not use is refused, and so is a workspace that may use none", () => {
  expect(placed({ pool: "mac" }, { runsOn: ["local"] })).toBe("PoolNotOpen");
  expect(placed({ pool: "mac/heavy" }, { runsOn: ["mac"] })).toBe("PoolNotOpen");
  expect(placed({}, { runsOn: [] })).toBe("PoolNotOpen");
  // A machine that was removed is not quietly another one.
  expect(placed({}, { runsOn: ["gone"] })).toBe("PoolNotOpen");
});

test("a change goes on where its checkouts are, also when its workspace may not start there any more", () => {
  const home = mac.id;
  expect(placed({}, { home })).toMatchObject({ worker: "mac", pool: "agents" });
  expect(placed({}, { home, runsOn: ["local", "mac/heavy"] })).toMatchObject({ pool: "heavy" });
  expect(placed({}, { home, runsOn: ["local"] })).toMatchObject({ worker: "mac", pool: "agents" });
  expect(placed({ pool: "mac/agents" }, { home, runsOn: ["local"] })).toMatchObject({ worker: "mac" });
  expect(placed({ pool: "local" }, { home })).toMatchObject({ worker: "local" });
});

test("a placement names itself again as a target", () => {
  const on = { worker: mac.id, pool: "heavy", backend: "host" as const };
  expect(placed(targetOf(on))).toEqual(on);
  expect(targetOf({ worker: mac.id, backend: "container", container: "node" })).toEqual({
    pool: "mac",
    backend: "container",
    container: "node",
  });
});

test("a backend the worker lacks is refused, never swapped for the one it has", () => {
  expect(placed({ pool: "mac", backend: "container" })).toBe("BackendUnavailable");
  expect(placed({ pool: "mac", container: "node" })).toBe("BackendUnavailable");
});

test("a worktree or a checkout in place runs only on the local worker's host", () => {
  const tied = { checkouts: [{ name: "repo", selfContained: false }] };
  expect(placed({}, tied)).toEqual({ worker: "local", pool: "local", backend: "host" });
  expect(placed({ backend: "container" }, tied)).toBe("CheckoutIncompatibleWithRunner");
  expect(placed({ pool: "mac" }, tied)).toBe("CheckoutIncompatibleWithRunner");
  const said = place(input({ backend: "container" }, tied));
  expect(said._tag === "Refused" && said.refusal.message).toContain("make it a clone");
  // A change with no checkout at all has nothing that ties it down.
  expect(placed({ backend: "container" }, { checkouts: [] })).toMatchObject({ backend: "container" });
});

test("a container profile nobody defined is refused", () => {
  expect(placed({ container: "rust" })).toBe("UnknownContainerProfile");
});

test("a pinned pane is the local worker's host whatever is asked", () => {
  expect(placed({ pool: "mac", backend: "container" }, { pinned: true })).toEqual({
    worker: "local",
    backend: "host",
  });
  expect(placed({}, { pinned: true, workers: [mac] })).toBe("NoMatchingWorker");
});

test("a target is laid together level by level, field by field", () => {
  expect(mergeTargets({ backend: "container" }, undefined, { pool: "mac" })).toEqual({
    pool: "mac",
    backend: "container",
  });
  expect(mergeTargets({ pool: "mac/heavy" }, { backend: "host" })).toEqual({
    pool: "mac/heavy",
    backend: "host",
  });
  expect(mergeTargets({ pool: "mac/heavy" }, { pool: "local" })).toEqual({ pool: "local" });
  expect(mergeTargets()).toEqual({});
});

test("a backend and a container profile are one choice: the level that speaks last decides both", () => {
  // The settings say host; a script that names a profile asks for a container, and gets one.
  expect(mergeTargets({ backend: "host" }, { container: "node" })).toEqual({
    backend: "container",
    container: "node",
  });
  expect(placed(mergeTargets({ backend: "host" }, { container: "node" }))).toEqual({
    worker: "local",
    pool: "local",
    backend: "container",
    container: "node",
  });
  // The settings say a container; a request for the host drops the profile with it.
  expect(mergeTargets({ backend: "container", container: "node" }, { backend: "host" })).toEqual({
    backend: "host",
  });
  // A container asked for without a profile keeps the one a level before named.
  expect(mergeTargets({ container: "node" }, { backend: "container" })).toEqual({
    backend: "container",
    container: "node",
  });
});

test("the host together with a container profile is refused, not read one way", () => {
  expect(mergeTargets({}, { backend: "host", container: "node" })).toEqual({
    backend: "host",
    container: "node",
  });
  expect(placed({ backend: "host", container: "node" })).toBe("ContradictoryTarget");
});
