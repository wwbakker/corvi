/** What the Workers page says of a pool, in words. */
import type { PoolSessionDto, PoolStatusDto, QueuedWorkDto } from "@corvi/contracts/pools";
import type { WorkerInfoDto } from "@corvi/contracts/runners";

/** Where a pool's sessions run: `this machine · in a container (node)`. */
export const targetText = ({ worker, selector, backend, container }: PoolStatusDto["target"]): string => {
  const where =
    selector !== undefined
      ? `workers with ${
          Object.entries(selector)
            .map(([label, value]) => `${label}=${value}`)
            .join(", ") || "any labels"
        }`
      : worker === undefined || worker === "local"
        ? "this machine"
        : worker;
  const how =
    container !== undefined
      ? `in a container (${container})`
      : backend === "container"
        ? "in a container"
        : backend === "host"
          ? "on the worker itself"
          : undefined;
  return how === undefined ? where : `${where} · ${how}`;
};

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

/** The worker a session is on, when it is not the server's own machine. */
export const awayWorker = (
  { worker }: PoolSessionDto,
  workers: readonly WorkerInfoDto[] | undefined,
): string | undefined =>
  worker === "local" ? undefined : (workers?.find((one) => one.id === worker)?.name ?? worker);
