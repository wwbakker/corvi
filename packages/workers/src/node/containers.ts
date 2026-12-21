/** What ships with the worker for its `container` backend, by path: the server that opens a
 * session names the file, and the worker on that machine reads it. */
import { fileURLToPath } from "node:url";

import { detectRuntime } from "./host/container.ts";

/** Corvi's own Containerfile: what a container is built from when its profile names no image and no
 * Containerfile. Node, git and a shell. */
export const defaultContainerfile = (): string =>
  fileURLToPath(new URL("../../containers/default/Containerfile", import.meta.url));

/** The container runtime a worker started on this machine with `env` would find, by its program,
 * or undefined when none answers: what the local worker will say of itself, asked without starting
 * it. It runs the runtime's own `info`, which can take seconds. */
export const containerRuntimeHere = (env: NodeJS.ProcessEnv): Promise<string | undefined> =>
  detectRuntime(env).then((found) => found?.program);
