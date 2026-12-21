/** What ships with the worker for its `container` backend, by path: the server reads the built-in
 * container profiles from there, and names the Containerfile a session's container is built from. */
import { fileURLToPath } from "node:url";

import { detectRuntime } from "./host/container.ts";

/** The tag the worker builds a Containerfile's text under: for a reader that wants to know which
 * built image a profile's body is. */
export { imageTagOf } from "./host/container.ts";

/** The folder of the built-in container profiles (`default.container.md`: Corvi's own Containerfile,
 * Node, git, a shell and the agent programs), read flat as a source of configuration files. */
export const builtinContainerProfilesDir = (): string =>
  fileURLToPath(new URL("../../containers", import.meta.url));

/** The container runtime a worker started on this machine with `env` would find, by its program,
 * or undefined when none answers: what the local worker will say of itself, asked without starting
 * it. It runs the runtime's own `info`, which can take seconds. */
export const containerRuntimeHere = (env: NodeJS.ProcessEnv): Promise<string | undefined> =>
  detectRuntime(env).then((found) => found?.program);
