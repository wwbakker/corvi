/** The server as this checkout builds it, for tests and for a sandbox. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal } from "@corvi/blood/node/blood";
import { HOST_PROGRAM, hostProgram } from "@corvi/terminal-host/node/host-identity";
import { buildProgram } from "./program.ts";

const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));

/** Where `corvi` is built, which is the server and the command line. */
export const CORVI = fileURLToPath(new URL("../out/corvi", import.meta.url));

/** Build `corvi` and the terminal host. Quick when nothing changed. */
export const buildCorvi = async (): Promise<void> => {
  const host = spawnSync("bun", ["run", "build:host"], {
    cwd: CHECKOUT,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (host.status !== 0) throw new Refusal("the terminal host could not be built");
  await buildProgram("corvi_server.main", CORVI);
};

/** Put a `corvi` in `folder` that is this program. */
export const placeCorvi = async (folder: string, corvi = CORVI): Promise<void> => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "corvi"), `#!/bin/sh\nexec '${corvi}' "$@"\n`);
  await chmod(join(folder, "corvi"), 0o755);
};

/** Make `folder` what a server finds beside itself once it is installed: the terminal host, Corvi's parts for the
 * harnesses, and `corvi` for the terminals. Answers the variable that says so. */
export const besideIn = async (folder: string, corvi = CORVI): Promise<Record<string, string>> => {
  if (!existsSync(folder)) {
    await placeCorvi(folder, corvi);
    await symlink(hostProgram(), join(folder, HOST_PROGRAM));
    await symlink(join(CHECKOUT, "integrations"), join(folder, "integrations"));
  }
  return { CORVI_PROGRAMS: folder };
};

if (import.meta.main)
  await buildCorvi().catch((failure: unknown) => {
    console.error(failure instanceof Refusal ? failure.message : failure);
    process.exit(1);
  });
