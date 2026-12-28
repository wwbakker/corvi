/** Stand-ins for the programs the server calls. */
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Put a shell script called `name` in the folder that is first on the server's PATH. */
export const standIn = async (root: string, name: string, script: string): Promise<void> => {
  const folder = join(root, "bin");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, name), `#!/bin/sh\n${script}\n`);
  await chmod(join(folder, name), 0o755);
};
