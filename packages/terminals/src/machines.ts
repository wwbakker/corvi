/**
 * The pools of machines: which a reference names, which one a session is in, and which a workspace
 * may use. Pure: the server reads the settings and the sessions, and acts on the answer.
 */
import type { MachinePoolDto, MachinesSettingsDto } from "@corvi/contracts/machines";
import type { WorkerInfoDto } from "@corvi/contracts/runners";

import type { PoolLoad } from "./pools.ts";

/** What these rules need of a machine. */
export type Machine = Pick<WorkerInfoDto, "id" | "name">;

/** A pool and the machine it is on. */
export type PoolOnMachine<M extends Machine = Machine> = {
  readonly machine: M;
  readonly pool: MachinePoolDto;
};

/** A machine's pools, never none: one nothing is kept of has a pool of its own name, without limits. */
export const poolsOn = (
  machine: Machine,
  settings: MachinesSettingsDto,
): readonly [MachinePoolDto, ...MachinePoolDto[]] => {
  const [first, ...rest] = settings[machine.id]?.pools ?? [];
  return first === undefined ? [{ name: machine.name.replaceAll("/", "-") }] : [first, ...rest];
};

/** The reference to store: by the machine's id, which a rename of the machine leaves alone. */
export const referenceTo = ({ machine, pool }: PoolOnMachine): string => `${machine.id}/${pool.name}`;

/** The pool a reference names, or undefined when there is no such machine or it has no such pool. An
 * id goes before a name: a machine may be called what another one's id is. */
export const poolNamed = <M extends Machine>(
  reference: string,
  machines: readonly M[],
  settings: MachinesSettingsDto,
): PoolOnMachine<M> | undefined => {
  const on = (called: (machine: M) => string): PoolOnMachine<M> | undefined => {
    for (const machine of machines) {
      const [first, ...rest] = poolsOn(machine, settings);
      if (reference === called(machine)) return { machine, pool: first };
      const pool = [first, ...rest].find((one) => reference === `${called(machine)}/${one.name}`);
      if (pool !== undefined) return { machine, pool };
    }
    return undefined;
  };
  return on((machine) => machine.id) ?? on((machine) => machine.name);
};

/** A pool as a person reads it: the machine's name, with the pool's where there are several. */
export const poolLabel = ({ machine, pool }: PoolOnMachine, settings: MachinesSettingsDto): string =>
  poolsOn(machine, settings).length === 1 ? machine.name : `${machine.name}/${pool.name}`;

/** Whether any pool holds work back. */
export const hasLimits = (settings: MachinesSettingsDto): boolean =>
  Object.values(settings).some(({ pools }) =>
    pools.some(({ active, total }) => active !== undefined || total !== undefined),
  );

/** The pool a session on a machine is in: the one it was opened in, and the machine's first when it
 * says none or that one is gone, so that nothing that runs is left out of the count. */
export const poolOfSession = (
  machine: Machine,
  openedIn: string | undefined,
  settings: MachinesSettingsDto,
): MachinePoolDto => {
  const pools = poolsOn(machine, settings);
  return pools.find((pool) => pool.name === openedIn) ?? pools[0];
};

/** The pools a workspace may use, in its order, each once. A reference that names none now is left
 * out: its machine may have been removed. */
export const poolsOpenTo = <M extends Machine>(
  runsOn: readonly string[],
  machines: readonly M[],
  settings: MachinesSettingsDto,
): readonly PoolOnMachine<M>[] => {
  const found = new Map<string, PoolOnMachine<M>>();
  for (const reference of runsOn) {
    const named = poolNamed(reference, machines, settings);
    if (named !== undefined && !found.has(referenceTo(named))) found.set(referenceTo(named), named);
  }
  return [...found.values()];
};

/** Whether one more session may start in a pool that holds this much. */
export const hasRoomFor = (pool: MachinePoolDto, load: PoolLoad): boolean =>
  load.active < (pool.active ?? Infinity) && load.total < (pool.total ?? Infinity);

/** Whether a pool cannot move by itself: something waits, every place is taken, and nothing in it
 * works. Without a limit on what is open it always can. */
export const cannotMove = (pool: MachinePoolDto, load: PoolLoad, waiting: number): boolean =>
  waiting > 0 && load.active === 0 && load.total >= (pool.total ?? Infinity);
