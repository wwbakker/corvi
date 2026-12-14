/** The file system half of actions: where the shipped ones are. Discovery reads the files on the
 * server (by their `.script.md` and `.prompt.md` extensions, anywhere in a root) and merges them with the pure rules
 * (`../discovery`). */
import { fileURLToPath } from "node:url";

/** Where the shipped default actions live: the package's own `builtins/`, read-only files in
 * the same format as user files. */
export const builtinActionsDir = (): string => fileURLToPath(new URL("../../builtins/", import.meta.url));
