/** Where a server puts things under a worker's root beside the changes: said once, for the server
 * that writes them and the worker that removes them. */
import { join } from "node:path";

/** What a server delivered for its panes. No change is named like it: an id never starts with a dot. */
export const deliveredRoot = (root: string): string => join(root, ".delivered");

/** The state of the agents that run there, a directory per change. It holds logins. */
export const agentStateRoot = (root: string): string => join(deliveredRoot(root), "agents");
