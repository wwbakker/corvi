/** Where a window runs, as the page says and asks it. Pure: the new-terminal dialog's choices and a
 * tab's badge read one rule each, and so do their tests. */
import {
  DEFAULT_CONTAINER_PROFILE,
  type RunnerChoicesDto,
  type RunnerTargetDto,
} from "@corvi/contracts/runners";
import type { TerminalWindow } from "@corvi/contracts/terminal";

/** The name a profile's key or reference ends in: `workspace:envs/node` → `node`. */
const profileName = (reference: string): string =>
  reference
    .slice(reference.lastIndexOf(":") + 1)
    .split("/")
    .at(-1) ?? "";

/** A tab's badge for a window that does not run on this machine itself: `local · container`, with
 * the profile's name when it is not Corvi's own. Undefined for the local worker's host. */
export const runnerBadge = (window: Pick<TerminalWindow, "runner">): string | undefined => {
  const runner = window.runner;
  if (runner === undefined) return undefined;
  const backend =
    runner.backend === "container" &&
    runner.container !== undefined &&
    runner.container !== `builtin:${DEFAULT_CONTAINER_PROFILE}` &&
    runner.container !== DEFAULT_CONTAINER_PROFILE
      ? `container ${profileName(runner.container)}`
      : runner.backend;
  return `${runner.worker} · ${backend}`;
};

/** One choice of the dialog's "Runs" selector. */
export type RunnerOption = {
  /** The selector's value: empty for "as the change says". */
  readonly value: string;
  readonly label: string;
  /** Why it cannot be picked here. */
  readonly unavailable?: string;
};

const CONTAINER = "container:";

/** What a target with nothing asked over it means, in a few words. */
const describeTarget = (target: RunnerTargetDto): string => {
  const backend = target.backend ?? (target.container !== undefined ? "container" : "host");
  const where = target.worker ?? (target.selector !== undefined ? "a matching worker" : "this machine");
  return backend === "container"
    ? `${where}, in a container${target.container === undefined ? "" : ` (${target.container})`}`
    : where;
};

/** The selector's choices: what the change says, this machine itself, and a container of each
 * profile. A container is listed where no runtime answers too, saying so: a choice that is missing
 * without a word reads as a feature that does not exist. */
export const runnerOptions = (choices: RunnerChoicesDto): RunnerOption[] => {
  const local = choices.workers.find((worker) => worker.local);
  const noContainers =
    local === undefined || local.backends.includes("container")
      ? undefined
      : "no container runtime on this machine";
  return [
    { value: "", label: `As the change says (${describeTarget(choices.target)})` },
    { value: "host", label: "On this machine" },
    ...choices.containers.map((profile) => ({
      value: `${CONTAINER}${profile.reference}`,
      // A repository's profile says whose: two checkouts can each have one of a name.
      label: `In a container: ${profile.label}${profile.source === "repository" && profile.sourceLabel !== undefined ? ` (${profile.sourceLabel})` : ""}`,
      ...(noContainers === undefined ? {} : { unavailable: noContainers }),
    })),
  ];
};

/** The target a choice asks for; undefined for "as the change says". */
export const runnerOfOption = (value: string): RunnerTargetDto | undefined =>
  value === ""
    ? undefined
    : value === "host"
      ? { backend: "host" }
      : value.startsWith(CONTAINER)
        ? { backend: "container", container: value.slice(CONTAINER.length) }
        : undefined;
