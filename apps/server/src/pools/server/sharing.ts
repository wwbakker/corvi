/**
 * Pools that more than one Corvi uses. A machine keeps what its pools are and what each Corvi holds there
 * (`@corvi/workers`, `node/remote/sharedPools.ts`); this is this server's side of it, for its own machine
 * while that runs sessions for another Corvi, and for every machine it was added to.
 *
 * The config file has this server's copy of the pools, which it shows and places by, also while the
 * machine is away. Which of the two is the newer is told by what they were when they were last the same.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { stateDir } from "@corvi/configuration/node";
import type { MachinePoolDto } from "@corvi/contracts/machines";
import { LOCAL_WORKER, type WorkerId, type WorkerInfoDto } from "@corvi/contracts/runners";
import { workerConnected, workerFiles } from "@corvi/terminals/node/workers";
import {
  OWN_CORVI,
  readPairing,
  sharePools,
  type HeldByPool,
  type PoolsAnswered,
  type PoolsAsked,
} from "@corvi/workers/node/remote";

import { writeAtomic } from "../../capabilities/files.ts";
import { runtimeConfig } from "../../capabilities/runtime.ts";

/** A machine that does not answer holds up what waits no longer than this. */
const ANSWER_MS = 3_000;
class NoAnswer extends Error {}

/** Whether another Corvi may run sessions on a machine too. This one's own is only shared while it was
 * added to another. */
const isShared = (id: WorkerId): boolean =>
  id === LOCAL_WORKER ? readPairing() !== undefined : workerConnected(id);

/** The machines that could not say: an older Corvi there, or no answer. Each is logged once. */
const cannot = new Set<WorkerId>();

const ask = async (id: WorkerId, asked: PoolsAsked): Promise<PoolsAnswered> => {
  if (id === LOCAL_WORKER) return sharePools(OWN_CORVI, asked);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silent = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswer("the machine did not answer")), ANSWER_MS);
  });
  try {
    return (await Promise.race([workerFiles(id).call("pools", asked), silent])) as PoolsAnswered;
  } finally {
    clearTimeout(timer);
  }
};

/** What the others were last heard to hold, by machine: used while it does not answer. */
const lastHeard = new Map<WorkerId, HeldByPool>();

/** What a person is told of a machine whose limits hold for this server's work alone. */
export const notShared = (id: WorkerId): string | undefined =>
  cannot.has(id) && isShared(id)
    ? `Its limits count only this Corvi's work now${id === LOCAL_WORKER ? "." : ": update Corvi there."}`
    : undefined;

/** Undefined for a machine that is not shared, or cannot say. */
const tell = (id: WorkerId, asked: PoolsAsked): Effect.Effect<PoolsAnswered | "silent" | undefined> =>
  Effect.promise(async () => {
    if (!isShared(id)) {
      if (id === LOCAL_WORKER) lastHeard.delete(id);
      return undefined;
    }
    try {
      const answer = await ask(id, asked);
      cannot.delete(id);
      lastHeard.set(id, answer.others);
      return answer;
    } catch (error) {
      if (!cannot.has(id)) {
        cannot.add(id);
        console.error(`the pools of the machine ${id} are not shared: ${String(error)}`);
      }
      return error instanceof NoAnswer ? "silent" : undefined;
    }
  });

/** Say what this server holds on each machine, and hear what the others hold there. */
export const heldByOthers = (
  machines: readonly WorkerInfoDto[],
  heldOn: (machine: WorkerInfoDto) => HeldByPool,
): Effect.Effect<ReadonlyMap<WorkerId, HeldByPool>> =>
  Effect.forEach(machines, (machine) => tell(machine.id, { held: heldOn(machine) }), {
    concurrency: "unbounded",
    discard: true,
  }).pipe(Effect.map(() => new Map(lastHeard)));

/** Take a place on a machine, for something that is about to start. One that is not shared is this
 * server's own to count, and its count decided already. One that does not answer in time gives none. */
export const takePlace = (machine: WorkerId, pool: string, held: HeldByPool): Effect.Effect<boolean> =>
  Effect.map(tell(machine, { held, take: pool }), (answer) =>
    answer === "silent" ? false : (answer?.taken ?? true),
  );

/** The pools as this server and the machine had them when they last agreed, by machine. */
type Agreed = Readonly<Record<string, readonly MachinePoolDto[]>>;
const agreedFile = (): string => join(stateDir(), "machine-pools.json");
const readAgreed = async (): Promise<Agreed> => {
  try {
    return JSON.parse(await readFile(agreedFile(), "utf8")) as Agreed;
  } catch {
    // The first time, or not to be read: the word of the machine's own Corvi then stands.
    return {};
  }
};

const same = (
  one: readonly MachinePoolDto[] | undefined,
  other: readonly MachinePoolDto[] | undefined,
): boolean =>
  JSON.stringify(one?.map(({ name, active, total }) => [name, active, total])) ===
  JSON.stringify(other?.map(({ name, active, total }) => [name, active, total]));

/** Whose word on a machine's pools stands, this server's or what the machine keeps: the one that changed
 * since they agreed. When both did, or they never agreed, the machine's own Corvi has the last word: `own`
 * is whether this is that one. */
export const newerPools = (
  mine: readonly MachinePoolDto[] | undefined,
  theirs: readonly MachinePoolDto[] | undefined,
  agreed: readonly MachinePoolDto[] | undefined,
  own: boolean,
): "same" | "mine" | "theirs" => {
  if (same(mine, theirs)) return "same";
  if (theirs === undefined) return "mine";
  if (mine === undefined) return "theirs";
  if (agreed !== undefined && same(theirs, agreed)) return "mine";
  if (agreed !== undefined && same(mine, agreed)) return "theirs";
  return own ? "mine" : "theirs";
};

/** Have this server's copy of each machine's pools and the machine's own say the same. */
export const agreeOnPools = (
  machines: readonly WorkerInfoDto[],
  heldOn: (machine: WorkerInfoDto) => HeldByPool,
  adopt: (id: WorkerId, pools: readonly MachinePoolDto[]) => Effect.Effect<void>,
): Effect.Effect<ReadonlyMap<WorkerId, HeldByPool>> =>
  Effect.gen(function* () {
    const before = yield* Effect.promise(readAgreed);
    // A machine that was removed is not remembered.
    let agreed: Agreed = Object.fromEntries(
      Object.entries(before).filter(([id]) => machines.some((machine) => machine.id === id)),
    );
    for (const machine of machines) {
      const { id } = machine;
      const held = heldOn(machine);
      const answer = yield* tell(id, { held });
      if (answer === undefined || answer === "silent") continue;
      const mine = runtimeConfig().machines[id]?.pools;
      const newer = newerPools(mine, answer.pools, before[id], id === LOCAL_WORKER);
      if (newer === "mine" && mine !== undefined) yield* tell(id, { held, pools: mine });
      if (newer === "theirs" && answer.pools !== undefined) yield* adopt(id, answer.pools);
      const now = newer === "mine" ? mine : answer.pools;
      if (now !== undefined && !same(now, agreed[id])) agreed = { ...agreed, [id]: now };
    }
    if (JSON.stringify(agreed) !== JSON.stringify(before))
      yield* Effect.promise(() =>
        writeAtomic(agreedFile(), `${JSON.stringify(agreed, null, 2)}\n`).catch((error: unknown) =>
          console.error(`${agreedFile()} could not be written: ${String(error)}`),
        ),
      );
    return new Map(lastHeard);
  });

/** Whether any machine is shared now, of the others and this one. */
export const sharesAny = (others: readonly WorkerId[]): boolean => [LOCAL_WORKER, ...others].some(isShared);
