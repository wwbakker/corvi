/** What the Machines page says of a pool and a machine, in words. */
import type { MachinePoolDto, MachinesSettingsDto, MachineStatusDto } from "@corvi/contracts/machines";
import type { PoolSessionDto, PoolStatusDto, QueuedWorkDto } from "@corvi/contracts/pools";

const KINDS: Readonly<Record<PoolSessionDto["kind"] | QueuedWorkDto["kind"], string>> = {
  agent: "Agent",
  subagent: "Subagent",
  run: "Script",
  script: "Script",
  shell: "Shell",
};
export const kindText = (kind: keyof typeof KINDS): string => KINDS[kind];

/** What a session does to its pool now. */
export const sessionState = ({ active, coolingUntil }: PoolSessionDto, now: number): string => {
  if (!active) return "waiting";
  if (coolingUntil === undefined) return "working";
  const left = Math.max(0, Math.ceil((Date.parse(coolingUntil) - now) / 1000));
  return `cooling down, ${left}s`;
};

/** What a machine can run, in one line. */
export const abilities = ({ backends, runtime, harnesses }: MachineStatusDto): string =>
  [
    backends.includes("container") ? `Containers with ${runtime ?? "its own runtime"}` : "No containers",
    ...(harnesses.length === 0 ? [] : [harnesses.join(", ")]),
  ].join(" · ");

export const settingOf = ({ name, activeLimit, totalLimit }: PoolStatusDto): MachinePoolDto => ({
  name,
  ...(activeLimit === undefined ? {} : { active: activeLimit }),
  ...(totalLimit === undefined ? {} : { total: totalLimit }),
});

/** The machines' pools as the settings have them: what a reference is read against. */
export const settingsOfMachines = (machines: readonly MachineStatusDto[]): MachinesSettingsDto =>
  Object.fromEntries(machines.map((machine) => [machine.id, { pools: machine.pools.map(settingOf) }]));

/** The workspaces that may use any pool of a machine, each once. */
export const workspacesOf = (machine: MachineStatusDto): readonly string[] => [
  ...new Set(machine.pools.flatMap((pool) => pool.workspaces)),
];
