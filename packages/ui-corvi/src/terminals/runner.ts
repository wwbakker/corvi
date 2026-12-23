/** Where a window runs, as the page says and asks it. Pure: the new-terminal dialog's choices and a
 * tab's badge read one rule each, and so do their tests. */
import {
  DEFAULT_CONTAINER_PROFILE,
  type RunnerChoicesDto,
  type RunnerTargetDto,
} from "@corvi/contracts/runners";
import type { TerminalWindow } from "@corvi/contracts/terminal";
import { THIS_MACHINE } from "../machines/here.ts";

/** The name a profile's key or reference ends in: `workspace:envs/node` → `node`. */
const profileName = (reference: string): string =>
  reference
    .slice(reference.lastIndexOf(":") + 1)
    .split("/")
    .at(-1) ?? "";

/** A tab's badge for a window that does not run directly on the server's own machine: the machine, when
 * it is another, and the container, with its profile's name when that is not Corvi's own. */
export const runnerBadge = (window: Pick<TerminalWindow, "runner">): string | undefined => {
  const runner = window.runner;
  if (runner === undefined) return undefined;
  const own =
    runner.container === undefined ||
    runner.container === `builtin:${DEFAULT_CONTAINER_PROFILE}` ||
    runner.container === DEFAULT_CONTAINER_PROFILE;
  const parts = [
    ...(runner.worker === "local" ? [] : [runner.machine ?? runner.worker]),
    ...(runner.backend !== "container"
      ? []
      : [own ? "container" : `container ${profileName(runner.container ?? "")}`]),
  ];
  return parts.length === 0 ? undefined : parts.join(" · ");
};

/** One choice of a selector. */
export type RunnerOption = {
  /** The selector's value: empty for "as the change says". */
  readonly value: string;
  readonly label: string;
  /** Why it cannot be picked here. */
  readonly unavailable?: string;
};

type Pools = RunnerChoicesDto["pools"];

const labelOf = (pool: Pools[number], openHere: boolean): string =>
  pool.local && openHere ? pool.label.replace(/^[^/]*/, THIS_MACHINE.title) : pool.label;

const poolOf = (choices: RunnerChoicesDto, reference: string): Pools[number] | undefined =>
  choices.pools.find((pool) => pool.reference === (reference === "" ? choices.target.pool : reference));

/** The machines and pools the window can run in; none where there is nothing to choose. `openHere` is
 * whether the page is open on the server's own machine. */
export const poolOptions = (choices: RunnerChoicesDto, openHere: boolean): RunnerOption[] => {
  if (choices.pools.length < 2) return [];
  const usual = poolOf(choices, "");
  return [
    {
      value: "",
      label: `As the change says (${usual === undefined ? (choices.target.pool ?? "none") : labelOf(usual, openHere)})`,
    },
    ...choices.pools.map((pool) => ({
      value: pool.reference,
      label: labelOf(pool, openHere),
      ...(pool.connected ? {} : { unavailable: "cannot be reached" }),
    })),
  ];
};

const CONTAINER = "container:";

/** What a target asks for, in a few words. */
const describeEnvironment = ({ backend, container }: RunnerTargetDto): string =>
  (backend ?? (container !== undefined ? "container" : "host")) === "container"
    ? `in a container${container === undefined ? "" : ` (${container})`}`
    : "directly on the machine";

/** Directly on the machine, or in a container of each profile. A container is listed where none can run
 * too, saying so: a choice that is missing without a word reads as a feature that does not exist. */
export const environmentOptions = (choices: RunnerChoicesDto, pool = ""): RunnerOption[] => {
  const noContainers =
    poolOf(choices, pool)?.containers === false ? "that machine runs no containers" : undefined;
  return [
    { value: "", label: `As the change says (${describeEnvironment(choices.target)})` },
    { value: "host", label: "Directly on the machine" },
    ...choices.containers.map((profile) => ({
      value: `${CONTAINER}${profile.reference}`,
      // A repository's profile says whose: two checkouts can each have one of a name.
      label: `In a container: ${profile.label}${profile.source === "repository" && profile.sourceLabel !== undefined ? ` (${profile.sourceLabel})` : ""}`,
      ...(noContainers === undefined ? {} : { unavailable: noContainers }),
    })),
  ];
};

/** The target two choices ask for; undefined for "as the change says". */
export const runnerOfOptions = (pool: string, environment: string): RunnerTargetDto | undefined => {
  const target: RunnerTargetDto = {
    ...(pool === "" ? {} : { pool }),
    ...(environment === "host" ? { backend: "host" } : {}),
    ...(environment.startsWith(CONTAINER)
      ? { backend: "container", container: environment.slice(CONTAINER.length) }
      : {}),
  };
  return Object.keys(target).length === 0 ? undefined : target;
};
