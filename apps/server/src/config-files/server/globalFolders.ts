/** Corvi once kept configuration files in folders beside the config file (Global), and moved them
 * into the workspaces at its first start after that ended. It no longer does: a machine that was
 * not started in between still has the folders, and is told how to convert them. Nothing here
 * reads, moves or deletes a file. */
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import { configPath } from "../../workspace/server/index.ts";

const GLOBAL_FOLDERS = ["actions", "harnesses", "subagents", "workflow-steps", "workflow-templates"] as const;

/** The last commit on main that converts them. */
const LAST_CONVERTING_COMMIT = "7583bd51";

const isFolder = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** Say on stderr which of Global's folders are still there, if any. */
export const reportGlobalFolders: Effect.Effect<void> = Effect.sync(() => {
  const configDir = dirname(configPath());
  const left = GLOBAL_FOLDERS.filter((folder) => isFolder(join(configDir, folder)));
  if (left.length === 0) return;
  console.error(
    `${configDir}: ${left.map((folder) => `${folder}/`).join(", ")} ${left.length === 1 ? "is" : "are"} from an older Corvi and not read. ` +
      `To convert what is in ${left.length === 1 ? "it" : "them"}, start Corvi once at commit ${LAST_CONVERTING_COMMIT}, then this version again.`,
  );
});
