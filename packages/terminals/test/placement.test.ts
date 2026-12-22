import { expect, test } from "bun:test";

import { mergeTargets, WorkerId, type RunnerTargetDto, type WorkerInfoDto } from "@corvi/contracts/runners";
import { place, type PlacementInput } from "../src/placement.ts";

/**
 * Where a session runs, and every way it is refused. The scheduler never falls back: each refusal
 * here is a session that would otherwise have run somewhere it was not asked to.
 */

const worker = (patch: Partial<Omit<WorkerInfoDto, "id">> & { readonly id: string }): WorkerInfoDto => ({
  name: patch.id,
  local: false,
  connected: true,
  labels: {},
  backends: ["host"],
  harnesses: [],
  sessions: 0,
  differences: [],
  ...patch,
  id: WorkerId.make(patch.id),
});

const local = worker({ id: "local", local: true, labels: { os: "linux" }, backends: ["host", "container"] });
const mac = worker({ id: "mac", labels: { os: "darwin" } });

const input = (target: RunnerTargetDto, patch: Partial<PlacementInput> = {}): PlacementInput => ({
  target,
  checkouts: [{ name: "repo", selfContained: true }],
  workers: [local, mac],
  containerProfiles: ["node"],
  ...patch,
});

const placed = (target: RunnerTargetDto, patch: Partial<PlacementInput> = {}): unknown => {
  const result = place(input(target, patch));
  return result._tag === "Placed" ? result.placement : result.refusal.reason;
};

test("nothing asked for is the local worker's host", () => {
  expect(placed({})).toEqual({ worker: "local", backend: "host" });
});

test("a worker is found by name or by its labels, and a container by its profile", () => {
  expect(placed({ worker: "mac" })).toEqual({ worker: "mac", backend: "host" });
  expect(placed({ selector: { os: "darwin" } })).toEqual({ worker: "mac", backend: "host" });
  // The local worker answers a selector it matches before any other does.
  const linux = worker({ id: "aaa", labels: { os: "linux" } });
  expect(placed({ selector: { os: "linux" } }, { workers: [linux, local] })).toEqual({
    worker: "local",
    backend: "host",
  });
  // A profile is a container; none named is Corvi's own, which needs no definition.
  expect(placed({ container: "node" })).toEqual({ worker: "local", backend: "container", container: "node" });
  expect(placed({ backend: "container" })).toEqual({
    worker: "local",
    backend: "container",
    container: "default",
  });
});

test("no worker of that name or with those labels, or one that cannot be reached, is refused", () => {
  expect(placed({ worker: "nas" })).toBe("NoMatchingWorker");
  expect(placed({ selector: { os: "windows" } })).toBe("NoMatchingWorker");
  expect(placed({ worker: "mac" }, { workers: [local, { ...mac, connected: false }] })).toBe(
    "NoMatchingWorker",
  );
  // A selector never settles for a worker that is away, and nothing is the local worker's without one.
  expect(placed({ selector: { os: "darwin" } }, { workers: [local, { ...mac, connected: false }] })).toBe(
    "NoMatchingWorker",
  );
  expect(placed({}, { workers: [mac] })).toBe("NoMatchingWorker");
  const said = place(input({ selector: { os: "windows", arch: "arm64" } }));
  expect(said._tag === "Refused" && said.refusal.message).toBe(
    "no connected worker has os=windows, arch=arm64",
  );
});

test("a backend the worker lacks is refused, never swapped for the one it has", () => {
  expect(placed({ worker: "mac", backend: "container" })).toBe("BackendUnavailable");
  expect(placed({ worker: "mac", container: "node" })).toBe("BackendUnavailable");
});

test("a worktree or a checkout in place runs only on the local worker's host", () => {
  const tied = { checkouts: [{ name: "repo", selfContained: false }] };
  expect(placed({}, tied)).toEqual({ worker: "local", backend: "host" });
  expect(placed({ backend: "container" }, tied)).toBe("CheckoutIncompatibleWithRunner");
  expect(placed({ worker: "mac" }, tied)).toBe("CheckoutIncompatibleWithRunner");
  const said = place(input({ backend: "container" }, tied));
  expect(said._tag === "Refused" && said.refusal.message).toContain("make it a clone");
  // A change with no checkout at all has nothing that ties it down.
  expect(placed({ backend: "container" }, { checkouts: [] })).toMatchObject({ backend: "container" });
});

test("a container profile nobody defined is refused", () => {
  expect(placed({ container: "rust" })).toBe("UnknownContainerProfile");
});

test("a pinned pane is the local worker's host whatever is asked", () => {
  expect(placed({ worker: "mac", backend: "container" }, { pinned: true })).toEqual({
    worker: "local",
    backend: "host",
  });
  expect(placed({}, { pinned: true, workers: [mac] })).toBe("NoMatchingWorker");
});

test("a target is laid together level by level, and naming a worker replaces a selector", () => {
  expect(mergeTargets({ selector: { os: "linux" } }, undefined, { backend: "container" })).toEqual({
    selector: { os: "linux" },
    backend: "container",
  });
  expect(mergeTargets({ selector: { os: "linux" } }, { worker: "mac" })).toEqual({ worker: "mac" });
  expect(mergeTargets({ worker: "mac" }, { selector: { os: "linux" } })).toEqual({
    selector: { os: "linux" },
  });
  expect(mergeTargets({ worker: "mac" }, { backend: "container" })).toEqual({
    worker: "mac",
    backend: "container",
  });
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

test("of several workers with the labels, the change's home comes first, then one with a free slot", () => {
  const linux = worker({ id: "aaa", labels: { os: "linux" } });
  const nas = worker({ id: "nas", labels: { os: "linux" } });
  const target = { selector: { os: "linux" } };
  const workers = [nas, linux, local];
  const on = (patch: Partial<PlacementInput>): unknown =>
    (placed(target, { workers, ...patch }) as { worker: string }).worker;
  expect(on({})).toBe("local");
  expect(on({ roomOn: (one) => one.id !== "local" })).toBe("aaa");
  expect(on({ roomOn: (one) => one.id === "nas" })).toBe("nas");
  // Full everywhere is not a refusal: what waits, waits for the one it would have had.
  expect(on({ roomOn: () => false })).toBe("local");
  expect(on({ home: WorkerId.make("nas"), roomOn: (one) => one.id === "aaa" })).toBe("nas");
  // A home that does not match, or is away, is not preferred.
  expect(on({ home: WorkerId.make("mac") })).toBe("local");
});

test("a selector passes over a worker that cannot run it, however free it is", () => {
  const nas = worker({ id: "nas", labels: { os: "linux" } });
  const full = { workers: [nas, local], roomOn: (one: WorkerInfoDto): boolean => one.id === "nas" };
  const linux = { selector: { os: "linux" } };
  expect(placed(linux, full)).toMatchObject({ worker: "nas" });
  // No container runtime there.
  expect(placed({ ...linux, backend: "container" }, full)).toMatchObject({ worker: "local" });
  // A linked worktree stays on this machine.
  expect(placed(linux, { ...full, checkouts: [{ name: "repo", selfContained: false }] })).toMatchObject({
    worker: "local",
  });
  // What only the server knows, such as an agent whose login cannot go there.
  expect(placed(linux, { ...full, runsOn: (one) => one.local })).toMatchObject({ worker: "local" });
  // With none that can, the refusal still says why.
  expect(placed({ ...linux, backend: "container" }, { workers: [nas] })).toBe("BackendUnavailable");
});
