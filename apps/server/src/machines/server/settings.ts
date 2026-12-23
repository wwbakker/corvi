/** What is kept of the machines: the pools of each, and which workspaces may use it. Both are in the
 * config file, and changing either changes the other's references with it, in one write. */
import { Effect } from "effect";

import type { SettingsOverrides, Workspace } from "@corvi/configuration/config";
import { BadRequestError } from "@corvi/contracts/errors";
import { DEFAULT_RUNS_ON, type MachinePoolDto } from "@corvi/contracts/machines";
import type { WorkerInfoDto } from "@corvi/contracts/runners";
import { poolNamed, poolsOn, type Machine } from "@corvi/terminals/machines";

import { announce } from "../../capabilities/bus.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import { workerInfos } from "../../terminals/server/workerInfos.ts";
import {
  machinesFrom,
  reloadConfig,
  updateConfigFile,
  workspaces,
  workspacesFrom,
  type ConfigFile,
} from "../../workspace/server/index.ts";

type File = Parameters<Parameters<typeof updateConfigFile>[0]>[0];

const knownMachines: Effect.Effect<readonly WorkerInfoDto[], BadRequestError> = Effect.tryPromise({
  try: () => workerInfos(),
  catch: (error) => new BadRequestError({ message: messageOf(error) }),
});

const machineOf = (
  id: string,
): Effect.Effect<readonly [WorkerInfoDto, readonly WorkerInfoDto[]], BadRequestError> =>
  Effect.flatMap(knownMachines, (machines) => {
    const machine = machines.find((one) => one.id === id);
    return machine === undefined
      ? Effect.fail(new BadRequestError({ message: `there is no machine "${id}"` }))
      : Effect.succeed([machine, machines] as const);
  });

/** The file with every list of `runsOn` in it rewritten: the global one, and each workspace's own. A
 * list that comes back the same is not written, and a workspace without one is given its own only where it
 * then differs from the global one. */
const withRunsOn = (
  file: File,
  rewrite: (runsOn: readonly string[], workspace: Workspace | undefined) => readonly string[],
): File => {
  const shared = file.runsOn ?? DEFAULT_RUNS_ON;
  const sharedNext = rewrite(shared, undefined);
  const own = (workspace: Workspace): Pick<SettingsOverrides, "runsOn"> => {
    const now = workspace.settings?.runsOn;
    const next = rewrite(now ?? shared, workspace);
    const stays = now === undefined ? next.join("\n") === sharedNext.join("\n") : next === now;
    return stays ? {} : { runsOn: [...next] };
  };
  // The raw entries are kept, an unreadable one included: only those that read are looked at.
  const readable = new Set<unknown>(workspacesFrom(file.workspaces));
  return {
    ...file,
    ...(sharedNext === shared ? {} : { runsOn: [...sharedNext] }),
    ...(file.workspaces === undefined
      ? {}
      : {
          workspaces: file.workspaces.map((workspace) =>
            !readable.has(workspace) || workspace.remote !== undefined
              ? workspace
              : (() => {
                  const changed = own(workspace);
                  return changed.runsOn === undefined
                    ? workspace
                    : { ...workspace, settings: { ...workspace.settings, ...changed } };
                })(),
          ),
        }),
  };
};

const write = (update: (file: File) => File): Effect.Effect<void> =>
  updateConfigFile(update).pipe(
    Effect.andThen(reloadConfig),
    Effect.andThen(Effect.sync(() => announce("pools"))),
  );

const poolProblem = (pools: readonly MachinePoolDto[]): string | undefined => {
  if (pools.length === 0) return "a machine has at least one pool";
  const twice = pools.find((pool, index) => pools.findIndex(({ name }) => name === pool.name) !== index);
  if (twice !== undefined) return `the pool "${twice.name}" is named twice`;
  const upside = pools.find(
    ({ active, total }) => active !== undefined && total !== undefined && active > total,
  );
  return upside === undefined
    ? undefined
    : `the pool "${upside.name}" lets more sessions work (${upside.active}) than be open (${upside.total})`;
};

/** Keep a machine's pools as they are given. A workspace that may use one that goes may use the machine's
 * first instead. One that is not a machine here any more is left alone. */
export const keepMachinePools = (id: string, pools: readonly MachinePoolDto[]): Effect.Effect<void> =>
  poolProblem(pools) === undefined ? setMachinePools(id, pools).pipe(Effect.ignore) : Effect.void;

/** Set a machine's pools, as a person does. */
export const setMachinePools = (
  id: string,
  pools: readonly MachinePoolDto[],
): Effect.Effect<void, BadRequestError> =>
  Effect.gen(function* () {
    const problem = poolProblem(pools);
    if (problem !== undefined) return yield* new BadRequestError({ message: problem });
    const [machine, known] = yield* machineOf(id);
    yield* write((file) => {
      const before = machinesFrom(file.machines);
      const after = { ...before, [id]: { pools: [...pools] } };
      const stays = (reference: string): string => {
        const named = poolNamed(reference, known, before);
        return named === undefined ||
          named.machine.id !== machine.id ||
          poolNamed(reference, known, after)?.pool.name === named.pool.name
          ? reference
          : pools.some(({ name }) => name === named.pool.name)
            ? `${id}/${named.pool.name}`
            : id;
      };
      return {
        ...withRunsOn(file, (runsOn) => {
          const next = [...new Set(runsOn.map(stays))];
          return next.join("\n") === runsOn.join("\n") ? runsOn : next;
        }),
        machines: after,
      };
    });
  });

const isOn = (
  reference: string,
  machine: Machine,
  known: readonly Machine[],
  file: Pick<ConfigFile, "machines">,
): boolean => poolNamed(reference, known, machinesFrom(file.machines))?.machine.id === machine.id;

/** Set which workspaces may use a machine. One that may already keeps the pools it has there; one that is
 * new gets the machine's first pool, after what it could use before, so its work goes on where it went. */
export const setMachineWorkspaces = (
  id: string,
  chosen: readonly string[],
): Effect.Effect<void, BadRequestError> =>
  Effect.gen(function* () {
    const [machine, known] = yield* machineOf(id);
    const here = workspaces().filter((one) => one.remote === undefined);
    const unknown = chosen.find((one) => !here.some((workspace) => workspace.id === one));
    if (unknown !== undefined)
      return yield* new BadRequestError({ message: `there is no workspace "${unknown}" on this server` });
    yield* write((file) => {
      // With none configured there is one workspace, which is the global settings.
      const only = workspacesFrom(file.workspaces).length === 0 ? here[0]?.id : undefined;
      return withRunsOn(file, (runsOn, workspace) => {
        const of = workspace?.id ?? only;
        if (of === undefined) return runsOn;
        const uses = runsOn.some((reference) => isOn(reference, machine, known, file));
        if (uses === chosen.includes(of)) return runsOn;
        return uses ? runsOn.filter((reference) => !isOn(reference, machine, known, file)) : [...runsOn, id];
      });
    });
  });

/** Forget a machine that was removed: its pools, and that any workspace may use it. `machine` is as it was
 * while it was known. */
export const forgetMachine = (machine: Machine): Effect.Effect<void> =>
  write((file) => {
    const { [machine.id]: gone, ...machines } = machinesFrom(file.machines);
    const names = new Set(
      poolsOn(machine, gone === undefined ? {} : { [machine.id]: gone }).flatMap(({ name }) => [
        `${machine.id}/${name}`,
        `${machine.name}/${name}`,
      ]),
    );
    const left = (runsOn: readonly string[]): readonly string[] => {
      const next = runsOn.filter((one) => one !== machine.id && one !== machine.name && !names.has(one));
      return next.length === runsOn.length ? runsOn : next;
    };
    return { ...withRunsOn(file, left), machines };
  });
