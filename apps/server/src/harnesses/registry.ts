/** Every harness this server runs, the default first: each one's implementation, from its own
 * integration (`integrations/<harness>/harness`). The one place in the server that names them;
 * everything else asks this registry. */
import { harnessRegistry } from "@corvi/agents/harnesses";
import { antigravity } from "@corvi/antigravity-harness/node";
import { claude } from "@corvi/claude-harness/node";
import { opencode } from "@corvi/opencode-harness/node";
import { pi } from "@corvi/pi-harness/node";

export const HARNESSES = harnessRegistry([pi, claude, opencode, antigravity]);
