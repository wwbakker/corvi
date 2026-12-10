/**
 * The one opencode plugin Corvi installs (`bun run extension:install:opencode`), in the form
 * opencode 2 loads: `{ id, setup }`. Corvi's tools reach opencode as an MCP server each pane's
 * `OPENCODE_CONFIG_CONTENT` names, not from here.
 *
 * opencode runs `setup` once per directory it works in, all in one process, and gives each the
 * events of every directory. A pane is one process and reports once, so the first instance does
 * the work and the others stand by: when it is cleaned up, the next one takes over.
 */
import type { Plugin } from "./host.ts";
import { corviExec } from "./node/corvi.ts";
import { logLine } from "./node/log.ts";
import { startPane, type Pane } from "./pane.ts";
import { abortable } from "./relay-core.ts";

/** How long a cleanup waits for the last status to be published. */
const STOP_MS = 2000;

type Instance = { readonly start: () => Pane; pane: Pane | undefined };

/** The process's instances, the working one first. On `globalThis`, because opencode evaluates
 * this module anew when it reloads a plugin, and the old and the new must see each other. */
const INSTANCES = Symbol.for("corvi.opencode.instances");

const instancesOf = (holder: { [INSTANCES]?: Instance[] }): Instance[] => (holder[INSTANCES] ??= []);

/** Whether this opencode is a Corvi pane's own: in a Corvi session, and not one the pane's
 * opencode started from its shell tool, which would report over it and take its messages. */
const inCorviPane = (env: NodeJS.ProcessEnv): boolean =>
  (env.CORVI_SESSION_ID ?? "") !== "" && (env.OPENCODE_SESSION_ID ?? "") === "";

const plugin: Plugin = {
  id: "corvi",
  setup: async (context) => {
    if (!inCorviPane(process.env)) return async () => {};
    const instances = instancesOf(globalThis as { [INSTANCES]?: Instance[] });
    const instance: Instance = {
      start: () => startPane(context, corviExec, (message) => logLine(message)),
      pane: undefined,
    };
    instances.push(instance);
    if (instances.length === 1) instance.pane = instance.start();
    const leave = async (): Promise<void> => {
      try {
        // Stopped before it leaves the list: an instance that arrives or takes over meanwhile waits,
        // so its first status cannot land before this one's last.
        await instance.pane?.stop();
      } catch (error) {
        logLine(`stopping failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        instances.splice(instances.indexOf(instance), 1);
        const next = instances[0];
        if (next !== undefined) next.pane ??= next.start();
      }
    };
    let left: Promise<void> | undefined;
    return async () => {
      left ??= leave();
      // opencode waits for this before it exits: a `corvi` that hangs must not hold it up.
      await abortable(left, AbortSignal.timeout(STOP_MS));
    };
  },
};

export default plugin;
