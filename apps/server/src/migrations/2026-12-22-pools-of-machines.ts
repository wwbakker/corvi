/** Pools were a setting of a workspace, each over a target (a worker, labels, a backend, a container
 * profile), and a runner named a worker. A pool is a machine's now, a workspace lists the ones it may use
 * (`runsOn`), and a runner names one (`pool`).
 *
 * A pool of a machine as a whole becomes that machine's, and a runner's worker its first pool. Labels, and
 * a pool of a backend or a container profile, have no equal: they stay where they are, unread, and are
 * reported. */
import { join } from "node:path";

import type { ConfigFile } from "@corvi/configuration/config";
import { changeDirectories, editJsonFile, entryAt, isObject, namesIn, type JsonObject } from "./files.ts";
import type { Migration } from "./migration.ts";

const HERE = "local";

type Pool = { readonly name: string; readonly active?: number; readonly total?: number };
type Pools = Readonly<Record<string, readonly Pool[]>>;

const named = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const isLimit = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

/** The id of the machine a worker's id or name means; an unknown name stays itself, and is refused by name
 * when something is to run there. A machine that was removed keeps its record, and one added again under its
 * name is the one that is meant. */
const machineIds = (config: ConfigFile): ((worker: string) => string) => {
  const devices: readonly unknown[] = Array.isArray(config.devices) ? config.devices : [];
  const workers = devices
    .filter(isObject)
    .filter((device) => device["role"] === "worker" && device["revokedAt"] === undefined);
  return (worker) =>
    workers.some((device) => device["id"] === worker)
      ? worker
      : (named(workers.find((device) => device["name"] === worker)?.["id"]) ?? worker);
};

/** A pool that has an equal, on its machine. */
const convertible = (
  value: unknown,
  idOf: (worker: string) => string,
): { readonly machine: string; readonly pool: Pool } | undefined => {
  if (!isObject(value)) return undefined;
  const target = isObject(value["target"]) ? value["target"] : {};
  const name = named(value["name"])?.replaceAll("/", "-");
  if (name === undefined || Object.keys(target).some((key) => key !== "worker")) return undefined;
  const { active, total } = value;
  return {
    machine: idOf(named(target["worker"]) ?? HERE),
    pool: {
      name,
      ...(isLimit(active) ? { active } : {}),
      ...(isLimit(total) ? { total } : {}),
    },
  };
};

const higher = (one: number | undefined, other: number | undefined): number | undefined =>
  one === undefined || other === undefined ? undefined : Math.max(one, other);

/** The pools with one more: of two with a name on a machine, the higher limits stand, and none is the
 * highest. */
const withPool = (pools: Pools, machine: string, pool: Pool): Pools => {
  const there = pools[machine] ?? [];
  const same = there.find(({ name }) => name === pool.name);
  if (same === undefined) return { ...pools, [machine]: [...there, pool] };
  const [active, total] = [higher(same.active, pool.active), higher(same.total, pool.total)];
  const merged = {
    name: pool.name,
    ...(active === undefined ? {} : { active }),
    ...(total === undefined ? {} : { total }),
  };
  return { ...pools, [machine]: there.map((one) => (one === same ? merged : one)) };
};

/** A runner with its worker as a pool; one that names none is answered as it is. */
const withPoolRunner = (runner: JsonObject, idOf: (worker: string) => string): JsonObject => {
  const { worker, ...rest } = runner;
  if (worker === undefined) return runner;
  const name = named(worker);
  return { ...(name === undefined || rest["pool"] !== undefined ? {} : { pool: idOf(name) }), ...rest };
};

/** What a scope (the global settings, or a workspace's) held. */
type Scope = {
  /** The scope without what was converted. */
  readonly kept: JsonObject;
  /** The machine its runner named. */
  readonly runner?: string;
  /** Its pools in their order; undefined when it had no list of its own. */
  readonly pools?: readonly { readonly machine: string; readonly pool: Pool }[];
};

const readScope = (
  scope: JsonObject,
  where: string,
  idOf: (worker: string) => string,
  report: (title: string, detail: string) => void,
): Scope => {
  const { pools, runner, ...rest } = scope;
  const list: readonly unknown[] = Array.isArray(pools) ? pools : [];
  const equals = list.map((value) => convertible(value, idOf));
  const left = list.filter((_, index) => equals[index] === undefined);
  for (const value of left) {
    const name = (isObject(value) ? named(value["name"]) : undefined) ?? "without a name";
    report(
      `The pool "${name}" of ${where} limits nothing any more`,
      "A pool is a machine's now, and this one was by label, backend or container profile. It is still in the config file; set the limits you want on the Machines page.",
    );
  }
  if (isObject(runner) && runner["selector"] !== undefined)
    report(
      `The labels ${where} chose a machine by are not read any more`,
      "Choose its machines under Runs on in the settings. The labels are still in the config file.",
    );
  const worker = isObject(runner) ? named(runner["worker"]) : undefined;
  return {
    kept: {
      ...rest,
      ...(runner === undefined || (isObject(runner) && Object.keys(withoutWorker(runner)).length === 0)
        ? {}
        : { runner: isObject(runner) ? withoutWorker(runner) : runner }),
      ...(left.length === 0 ? {} : { pools: left }),
    },
    ...(worker === undefined ? {} : { runner: idOf(worker) }),
    ...(Array.isArray(pools) ? { pools: equals.filter((one) => one !== undefined) } : {}),
  };
};

const withoutWorker = ({ worker: _worker, ...rest }: JsonObject): JsonObject => rest;

/** What a workspace may use from now on: where its runner went, then this machine, then every machine it
 * had a pool on or a change was sent to. A machine is named by the first pool the workspace had there. */
const runsOnOf = (
  runner: string | undefined,
  scoped: Scope["pools"],
  asked: ReadonlySet<string>,
  pools: Pools,
): readonly string[] => {
  const machines = new Set([
    ...(runner === undefined ? [] : [runner]),
    HERE,
    ...(scoped ?? []).map(({ machine }) => machine),
    ...asked,
  ]);
  return [...machines].map((machine) => {
    const own = scoped?.find((one) => one.machine === machine)?.pool.name;
    return own === undefined || own === pools[machine]?.[0]?.name ? machine : `${machine}/${own}`;
  });
};

/** The list with the machines that are not in it yet. */
const withMachines = (runsOn: readonly string[], machines: ReadonlySet<string>): readonly string[] => [
  ...runsOn,
  ...[...machines].filter((machine) => !runsOn.some((one) => one.split("/")[0] === machine)),
];

const sameList = (one: readonly string[], other: readonly string[]): boolean =>
  one.length === other.length && one.every((item, index) => item === other[index]);

export const poolsOfMachines: Migration = {
  id: "2026-12-22-pools-of-machines",
  run: (config, { changeRoots }, report) => {
    const idOf = machineIds(config);

    /** The machines the changes of each workspace were sent to, by the workspace's id. */
    const asked = new Map<string, Set<string>>();
    for (const dir of changeDirectories(changeRoots)) {
      let workspace = "";
      const convert = (record: JsonObject): JsonObject => {
        const { runner } = record;
        if (!isObject(runner)) return record;
        if (runner["selector"] !== undefined)
          report(
            `The labels a change chose a machine by are not read any more`,
            `${dir}: it runs where its workspace does, until a machine is chosen for it.`,
          );
        const next = withPoolRunner(runner, idOf);
        const pool = named(next["pool"]);
        // One that was converted before counts too: a second run answers the same.
        if (pool !== undefined && !pool.includes("/"))
          asked.set(workspace, (asked.get(workspace) ?? new Set()).add(pool));
        return next === runner ? record : { ...record, runner: next };
      };
      editJsonFile(join(dir, "change.json"), (record) => {
        workspace = named(record["workspace"]) ?? "";
        return convert(record);
      });
      const queued = join(dir, "queued-runs.json");
      if (entryAt(queued) !== undefined)
        editJsonFile(queued, (file) => {
          const runs: readonly unknown[] = Array.isArray(file["runs"]) ? file["runs"] : [];
          const next = runs.map((one) => (isObject(one) ? convert(one) : one));
          return next.every((one, index) => one === runs[index]) ? file : { ...file, runs: next };
        });
      for (const id of namesIn(join(dir, "subagents"))) {
        const session = join(dir, "subagents", id, "session.json");
        if (entryAt(session) !== undefined) editJsonFile(session, convert);
      }
    }

    const { workspaces, ...top } = config as ConfigFile & { readonly workspaces?: readonly unknown[] };
    const global = readScope(top as JsonObject, "the global settings", idOf, report);
    const entries: readonly unknown[] = Array.isArray(workspaces) ? workspaces : [];
    const scopes = entries.map((entry) =>
      isObject(entry) && isObject(entry["settings"])
        ? readScope(
            entry["settings"],
            `the workspace ${named(entry["name"]) ?? "without a name"}`,
            idOf,
            report,
          )
        : undefined,
    );
    const known: Pools = isObject(config.machines)
      ? Object.fromEntries(
          Object.entries(config.machines as JsonObject).flatMap(([id, one]) =>
            isObject(one) && Array.isArray(one["pools"]) ? [[id, one["pools"] as readonly Pool[]]] : [],
          ),
        )
      : {};
    const pools = [global, ...scopes]
      .flatMap((scope) => scope?.pools ?? [])
      .reduce<Pools>((all, { machine, pool }) => withPool(all, machine, pool), known);

    /** The first workspace has the changes that name none. */
    const askedBy = (id: string | undefined, first: boolean): ReadonlySet<string> =>
      new Set([...(asked.get(id ?? "") ?? []), ...(first ? (asked.get("") ?? []) : [])]);
    const globalRunsOn = Array.isArray(config.runsOn)
      ? config.runsOn
      : runsOnOf(global.runner, global.pools, askedBy(undefined, entries.length === 0), pools);

    return {
      ...global.kept,
      ...(sameList(globalRunsOn, [HERE]) && config.runsOn === undefined ? {} : { runsOn: globalRunsOn }),
      ...(Object.keys(pools).length === 0
        ? {}
        : {
            machines: {
              ...(isObject(config.machines) ? (config.machines as JsonObject) : {}),
              ...Object.fromEntries(Object.entries(pools).map(([id, there]) => [id, { pools: there }])),
            },
          }),
      ...(workspaces === undefined
        ? {}
        : {
            workspaces: entries.map((entry, index) => {
              if (!isObject(entry) || entry["remote"] !== undefined) return entry;
              const scope = scopes[index];
              if (scope !== undefined && scope.kept["runsOn"] !== undefined)
                return { ...entry, settings: scope.kept };
              const sentTo = askedBy(named(entry["id"]), index === 0);
              const runsOn =
                scope?.runner === undefined && scope?.pools === undefined
                  ? withMachines(globalRunsOn, sentTo)
                  : runsOnOf(scope.runner ?? global.runner, scope.pools ?? global.pools, sentTo, pools);
              const own = sameList(runsOn, globalRunsOn) ? {} : { runsOn };
              return scope === undefined && Object.keys(own).length === 0
                ? entry
                : { ...entry, settings: { ...scope?.kept, ...own } };
            }),
          }),
    } as ConfigFile;
  },
};
