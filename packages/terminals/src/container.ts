/**
 * What a session in a container is given. Pure: the paths and variables go in, the mounts, the
 * variables and the command come out, so the list can be read (and tested) without a runtime.
 *
 * A container is an environment, not a boundary. It gets the change's directory, read and write,
 * and the user's own agent state, because the agent in it is the user's agent; what it does not get
 * is the rest of the home directory. Every path keeps the name it has on the worker, so a variable
 * that names one means the same inside: the one exception is the home directory, which is an empty
 * directory of the session's own.
 */
import type { ContainerMount } from "@corvi/workers/protocol";

/** Whether `path` is `parent` or under it. Both are absolute paths as the worker names them. */
const inside = (parent: string, path: string): boolean =>
  path === parent || path.startsWith(parent.endsWith("/") ? parent : `${parent}/`);

export type ContainerMountsInput = {
  /** The user's home directory on the worker, and the session's own directory that stands in for it. */
  readonly home: string;
  readonly sessionHome: string;
  /** The session's directory for what the worker makes for it: the API socket. */
  readonly sessionDir: string;
  /** Read and write: the change's directory, where the session starts, and the agent programs' own
   * state. Only ones that exist. */
  readonly writable: readonly string[];
  /** Read only: the Corvi checkout the command line runs from, and the directories Corvi generated
   * that the pane's variables name. Only ones that exist. */
  readonly readOnly: readonly string[];
  /** What the profile declares, with `~` expanded. */
  readonly declared: readonly ContainerMount[];
};

/** The mounts, outermost first. A path inside one already mounted at its own name with at least
 * the same access is left out; a declared mount is always stated, and wins its target. */
export const containerMounts = (input: ContainerMountsInput): ContainerMount[] => {
  const mounts: ContainerMount[] = [{ source: input.sessionHome, target: input.home }];
  const covered = (path: string, readOnly: boolean): boolean =>
    mounts.some(
      (mount) =>
        mount.source === mount.target && inside(mount.source, path) && (readOnly || mount.readOnly !== true),
    );
  const add = (path: string, readOnly: boolean): void => {
    if (covered(path, readOnly)) return;
    mounts.push({ source: path, target: path, ...(readOnly ? { readOnly: true } : {}) });
  };
  for (const path of [...input.writable].sort()) add(path, false);
  add(input.sessionDir, false);
  for (const path of [...input.readOnly].sort()) add(path, true);
  for (const mount of input.declared) {
    const at = mounts.findIndex((one) => one.target === mount.target);
    if (at === -1) mounts.push(mount);
    else mounts[at] = mount;
  }
  // A runtime mounts in the order given: a directory before what is mounted inside it.
  return mounts
    .map((mount, index) => ({ mount, index }))
    .sort((a, b) => a.mount.target.length - b.mount.target.length || a.index - b.index)
    .map(({ mount }) => mount);
};

/** The image's own `PATH` is the base inside, so the command line is put in front of it there, not
 * stated from outside. A shell window names the user's shell by its path on this machine;
 * where that is somewhere else (`/bin/zsh` on a Mac), the one of that name runs, and a place
 * without it runs the shell it has. */
const START =
  'PATH="$1:$PATH"; export PATH; shell="$2"; shift 2; ' +
  'if [ "$1" = "$shell" ] && ! command -v "$1" >/dev/null 2>&1; then ' +
  'shift; set -- "$(command -v "${shell##*/}" || command -v bash || echo /bin/sh)" "$@"; fi; ' +
  'case "$1" in */bash|*/zsh|*/sh|*/fish|bash|zsh|sh|fish) SHELL="$(command -v "$1")"; export SHELL;; esac; ' +
  'exec "$@"';

/** What the container runs for a session's command. */
export const containerCommand = (input: {
  /** The directory of the `corvi` command, in the mounted checkout. */
  readonly cliDir: string;
  /** The shell a shell window was opened with. */
  readonly shell: string;
  readonly command: readonly string[];
}): string[] => ["/bin/sh", "-c", START, "corvi-session", input.cliDir, input.shell, ...input.command];

/** The variables that are the worker's own and mean nothing, or something else, inside. */
const OF_THE_WORKER = [
  "PATH",
  "SHELL",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "SSH_AUTH_SOCK",
  "DISPLAY",
  "WAYLAND_DISPLAY",
];

/** The session's variables inside: what Corvi sets for the pane, the profile's own over that, and
 * where the home and the API are. */
export const containerVariables = (input: {
  /** What Corvi changes in the pane's environment (never the worker's whole environment). */
  readonly set: Readonly<Record<string, string>>;
  readonly profile: Readonly<Record<string, string>>;
  readonly home: string;
  /** Where the API is inside (`unix:<socket>`), and the variable the command line reads it from.
   * Absent while the server has no address to give. */
  readonly api?: { readonly variable: string; readonly address: string };
  readonly terminal?: string | undefined;
}): Record<string, string> => {
  const variables: Record<string, string> = { TERM: input.terminal ?? "xterm-256color", ...input.set };
  for (const name of OF_THE_WORKER) delete variables[name];
  return {
    ...variables,
    ...input.profile,
    HOME: input.home,
    ...(input.api === undefined ? {} : { [input.api.variable]: input.api.address }),
  };
};
