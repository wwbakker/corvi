/**
 * Placement: where a session runs. Pure: a target, what the change's checkouts allow and the
 * workers there are go in; a worker and a backend come out, or the reason there is none.
 *
 * There is no fallback. A target that cannot be met is refused by name, so a session that asked
 * for a container never quietly runs on the host, and one that asked for a machine never runs on
 * another.
 */
import {
  DEFAULT_CONTAINER_PROFILE,
  type PlacementDto,
  type PlacementRefusalDto,
  type RunnerTargetDto,
  type WorkerId,
  type WorkerInfoDto,
} from "@corvi/contracts/runners";

/** A checkout of the change, as far as placement cares: what it is called, and whether it is a
 * repository of its own inside the change directory (a clone). A checkout in place and a linked
 * worktree depend on a repository outside it. */
export type PlacedCheckout = { readonly name: string; readonly selfContained: boolean };

export type PlacementInput = {
  readonly target: RunnerTargetDto;
  readonly checkouts: readonly PlacedCheckout[];
  readonly workers: readonly WorkerInfoDto[];
  /** The container profiles that are defined, by name. */
  readonly containerProfiles: readonly string[];
  /** A pane that is nobody's change (the orchestrator's): it stays on the local worker's host. */
  readonly pinned?: boolean;
  /** The worker the change's checkouts are on, which a selector prefers when it matches: they then
   * need not move. */
  readonly home?: WorkerId;
  /** Whether what is asked for could start on this worker now (its pool has a free slot). A selector
   * prefers one where it could; it never refuses for want of one. Absent: everywhere. */
  readonly roomOn?: (worker: WorkerInfoDto) => boolean;
  /** Whether the server could run what is asked for on this worker, for what only it knows (an agent
   * whose login cannot go there). A selector passes over one where it could not. Absent: everywhere. */
  readonly runsOn?: (worker: WorkerInfoDto) => boolean;
};

export type PlacementResult =
  | { readonly _tag: "Placed"; readonly placement: PlacementDto }
  | { readonly _tag: "Refused"; readonly refusal: PlacementRefusalDto };

const refused = (reason: PlacementRefusalDto["reason"], message: string): PlacementResult => ({
  _tag: "Refused",
  refusal: { reason, message },
});

/** Whether a worker has every label a selector names. */
export const matchesSelector = (worker: WorkerInfoDto, selector: Readonly<Record<string, string>>): boolean =>
  Object.entries(selector).every(([label, value]) => worker.labels[label] === value);

/** Why no worker answers a target, in the target's own words. */
const noWorker = (target: RunnerTargetDto): string => {
  if (target.worker !== undefined) return `there is no worker "${target.worker}"`;
  if (target.selector !== undefined)
    return `no connected worker has ${Object.entries(target.selector)
      .map(([label, value]) => `${label}=${value}`)
      .join(", ")}`;
  return "this server has no local worker";
};

/** The backend a target asks for. Naming a container profile is asking for a container. */
export const backendOf = (target: RunnerTargetDto): PlacementDto["backend"] =>
  target.backend ?? (target.container !== undefined ? "container" : "host");

/** Why a worker cannot run what is asked for, whatever else it is doing. */
const refusalOn = (
  worker: WorkerInfoDto,
  { target, checkouts }: PlacementInput,
): PlacementResult | undefined => {
  const backend = backendOf(target);
  if (!worker.backends.includes(backend))
    return refused(
      "BackendUnavailable",
      backend === "container"
        ? `the worker "${worker.name}" has no container runtime that answers`
        : `the worker "${worker.name}" has no ${backend} backend`,
    );
  // A checkout in place, and a worktree linked to its repository, are only where that repository
  // is and is read from: the local worker's host.
  if (worker.local && backend === "host") return undefined;
  const tied = checkouts.find((one) => !one.selfContained);
  if (tied === undefined) return undefined;
  return refused(
    "CheckoutIncompatibleWithRunner",
    `${tied.name} is a worktree or a checkout in place, which runs only on this machine's host: ` +
      `make it a clone to run it ${worker.local ? "in a container" : `on "${worker.name}"`}`,
  );
};

/** The worker a target names: by name, by labels, or the local one. Of several with the labels, one
 * that can run it at all comes first, then the change's home, then one with a free slot, then the
 * local one, then by name, so the answer does not depend on the order workers connected in. */
const workerOf = (input: PlacementInput): WorkerInfoDto | undefined => {
  const { target, workers, home } = input;
  if (target.worker !== undefined)
    return workers.find((one) => one.id === target.worker || one.name === target.worker);
  if (target.selector !== undefined) {
    const selector = target.selector;
    const canRun = (one: WorkerInfoDto): boolean =>
      refusalOn(one, input) === undefined && (input.runsOn?.(one) ?? true);
    const hasRoom = (one: WorkerInfoDto): boolean => input.roomOn?.(one) ?? true;
    return workers
      .filter((one) => one.connected && matchesSelector(one, selector))
      .sort(
        (a, b) =>
          Number(canRun(b)) - Number(canRun(a)) ||
          Number(b.id === home) - Number(a.id === home) ||
          Number(hasRoom(b)) - Number(hasRoom(a)) ||
          Number(b.local) - Number(a.local) ||
          a.name.localeCompare(b.name),
      )[0];
  }
  return workers.find((one) => one.local);
};

export const place = (input: PlacementInput): PlacementResult => {
  const { target, workers } = input;
  const local = workers.find((one) => one.local);
  // A pinned pane takes no target at all: it is the server's own.
  if (input.pinned === true) {
    if (local === undefined) return refused("NoMatchingWorker", "this server has no local worker");
    return { _tag: "Placed", placement: { worker: local.id, backend: "host" } };
  }

  const worker = workerOf(input);
  if (worker === undefined) return refused("NoMatchingWorker", noWorker(target));
  if (!worker.connected)
    return refused("NoMatchingWorker", `the worker "${worker.name}" cannot be reached now`);

  if (target.backend === "host" && target.container !== undefined)
    return refused(
      "ContradictoryTarget",
      `the host backend was asked for together with the container profile "${target.container}": name one`,
    );
  const refusal = refusalOn(worker, input);
  if (refusal !== undefined) return refusal;

  const backend = backendOf(target);
  if (backend !== "container") return { _tag: "Placed", placement: { worker: worker.id, backend } };
  const container = target.container ?? DEFAULT_CONTAINER_PROFILE;
  // The default profile needs no definition: it is Corvi's own Containerfile.
  if (container !== DEFAULT_CONTAINER_PROFILE && !input.containerProfiles.includes(container))
    return refused("UnknownContainerProfile", `there is no container profile "${container}"`);
  return { _tag: "Placed", placement: { worker: worker.id, backend, container } };
};
