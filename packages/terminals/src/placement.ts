/**
 * Placement: where a session runs. Pure: a target, what the change's checkouts allow and the
 * workers there are go in; a worker and a backend come out, or the reason there is none.
 *
 * There is no fallback. A target that cannot be met is refused by name, so a session that asked
 * for a container never quietly runs on the host, and one that asked for a machine never runs on
 * another.
 */
import type { MachinesSettingsDto } from "@corvi/contracts/machines";
import {
  DEFAULT_CONTAINER_PROFILE,
  type PlacementDto,
  type PlacementRefusalDto,
  type RunnerTargetDto,
  type WorkerId,
  type WorkerInfoDto,
} from "@corvi/contracts/runners";

import { poolNamed, poolsOn, poolsOpenTo, referenceTo } from "./machines.ts";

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
  /** The pools of the machines, as the settings have them. */
  readonly machines: MachinesSettingsDto;
  /** The pools the change's workspace may use, in order: the first is where nobody says. */
  readonly runsOn: readonly string[];
  /** The machine the change's checkouts are on, when they stay there: it is not this one, or something of
   * the change runs. Its sessions go on there, whatever its workspace may use by now. */
  readonly home?: WorkerId;
};

export type PlacementResult =
  | { readonly _tag: "Placed"; readonly placement: PlacementDto }
  | {
      readonly _tag: "Refused";
      readonly refusal: PlacementRefusalDto;
      /** Where it would run, were that machine not away: what may wait can wait for it. */
      readonly away?: Pick<PlacementDto, "worker" | "pool">;
    };

const refused = (reason: PlacementRefusalDto["reason"], message: string): PlacementResult => ({
  _tag: "Refused",
  refusal: { reason, message },
});

/** The backend a target asks for. Naming a container profile is asking for a container. */
export const backendOf = (target: RunnerTargetDto): PlacementDto["backend"] =>
  target.backend ?? (target.container !== undefined ? "container" : "host");

/** A target that names exactly this placement. */
export const targetOf = ({ worker, pool, backend, container }: PlacementDto): RunnerTargetDto => ({
  pool: pool === undefined ? worker : `${worker}/${pool}`,
  backend,
  ...(container === undefined ? {} : { container }),
});

/** Why a worker cannot run what is asked for, whatever else it is doing. */
const refusalOn = (
  worker: WorkerInfoDto,
  { target, checkouts }: PlacementInput,
): PlacementResult | undefined => {
  const backend = backendOf(target);
  // What one that is away has is not known.
  if (worker.connected && !worker.backends.includes(backend))
    return refused(
      "BackendUnavailable",
      backend === "container"
        ? `"${worker.name}" has no container runtime that answers`
        : `"${worker.name}" cannot run sessions directly on it`,
    );
  // A checkout in place, and a worktree linked to its repository, are only where that repository
  // is and is read from: the local worker's host.
  if (worker.local && backend === "host") return undefined;
  const tied = checkouts.find((one) => !one.selfContained);
  if (tied === undefined) return undefined;
  return refused(
    "CheckoutIncompatibleWithRunner",
    `${tied.name} is a worktree or a checkout in place, which runs only directly on this machine: ` +
      `make it a clone to run it ${worker.local ? "in a container" : `on "${worker.name}"`}`,
  );
};

/** The pool a target names, or without one the change's home's or the workspace's first; or why it
 * cannot be used. */
const poolFor = ({
  target,
  workers,
  machines,
  runsOn,
  home,
}: PlacementInput): { readonly worker: WorkerInfoDto; readonly pool: string } | PlacementResult => {
  const open = poolsOpenTo(runsOn, workers, machines);
  const at = home === undefined ? undefined : workers.find((one) => one.id === home);
  if (target.pool === undefined) {
    if (at !== undefined) {
      const mine = open.find(({ machine }) => machine.id === at.id);
      return { worker: at, pool: (mine?.pool ?? poolsOn(at, machines)[0]).name };
    }
    const [first] = open;
    return first === undefined
      ? refused(
          "PoolNotOpen",
          runsOn.length === 0
            ? "this workspace may use no machine: choose one under Runs on in its settings"
            : `there is no ${runsOn.join(" or ")}, which is all this workspace may use: choose another under Runs on in its settings`,
        )
      : { worker: first.machine, pool: first.pool.name };
  }
  const named = poolNamed(target.pool, workers, machines);
  if (named === undefined) return refused("NoMatchingWorker", `there is no machine or pool "${target.pool}"`);
  const mayUse = named.machine.id === at?.id || open.some((one) => referenceTo(one) === referenceTo(named));
  return mayUse
    ? { worker: named.machine, pool: named.pool.name }
    : refused(
        "PoolNotOpen",
        `this workspace may not use "${target.pool}": add it under Runs on in the workspace's settings`,
      );
};

export const place = (input: PlacementInput): PlacementResult => {
  const { target, workers } = input;
  const local = workers.find((one) => one.local);
  // A pinned pane takes no target at all: it is the server's own.
  if (input.pinned === true) {
    if (local === undefined)
      return refused("NoMatchingWorker", "this server cannot run sessions on its own machine");
    return { _tag: "Placed", placement: { worker: local.id, backend: "host" } };
  }

  const chosen = poolFor(input);
  if ("_tag" in chosen) return chosen;
  const { worker, pool } = chosen;
  if (target.backend === "host" && target.container !== undefined)
    return refused(
      "ContradictoryTarget",
      `directly on the machine was asked for together with the container profile "${target.container}": name one`,
    );
  const refusal = refusalOn(worker, input);
  if (refusal !== undefined) return refusal;
  // Last: what can never run there does not wait for the machine to be back.
  if (!worker.connected)
    return {
      _tag: "Refused",
      refusal: { reason: "NoMatchingWorker", message: `"${worker.name}" cannot be reached now` },
      away: { worker: worker.id, pool },
    };

  const backend = backendOf(target);
  if (backend !== "container") return { _tag: "Placed", placement: { worker: worker.id, pool, backend } };
  const container = target.container ?? DEFAULT_CONTAINER_PROFILE;
  // The default profile needs no definition: it is Corvi's own Containerfile.
  if (container !== DEFAULT_CONTAINER_PROFILE && !input.containerProfiles.includes(container))
    return refused("UnknownContainerProfile", `there is no container profile "${container}"`);
  return { _tag: "Placed", placement: { worker: worker.id, pool, backend, container } };
};
