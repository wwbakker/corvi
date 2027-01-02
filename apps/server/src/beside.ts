/** The server as this checkout builds it, for tests and for a sandbox. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { cp, mkdir, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal } from "@corvi/blood/node/blood";
import { HOST_PROGRAM, hostProgram } from "@corvi/terminal-host/node/host-identity";
import { buildProgram, programName } from "./program.ts";

const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));

/** Where `corvi` is built, which is the server and the command line. */
export const CORVI = fileURLToPath(new URL(`../out/${programName("corvi")}`, import.meta.url));

/** Build `corvi` and the terminal host. Quick when nothing changed. */
export const buildCorvi = async (): Promise<void> => {
  const host = spawnSync("bun", ["run", "build:host"], {
    cwd: CHECKOUT,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (host.status !== 0) throw new Refusal("the terminal host could not be built");
  await buildProgram("corvi_server.main", CORVI);
};

/** Make a file and move it to `path`, over what is there: a server that runs can be using that. */
const replace = async (path: string, make: (path: string) => Promise<void>): Promise<void> => {
  const made = `${path}.${process.pid}-${randomUUID()}`;
  await make(made);
  await rename(made, path);
};

/** Put a `corvi` in `folder` that is this program. */
export const placeCorvi = async (folder: string, corvi = CORVI): Promise<void> => {
  await mkdir(folder, { recursive: true });
  if (process.platform === "win32") {
    if (existsSync(corvi)) await replace(join(folder, programName("corvi")), (path) => cp(corvi, path));
    await replace(join(folder, "corvi.cmd"), (path) =>
      writeFile(path, `@echo off\r\n"${corvi.replaceAll('"', '""').replaceAll("%", "%%")}" %*\r\n`),
    );
    return;
  }
  await replace(join(folder, "corvi"), (path) =>
    writeFile(path, `#!/bin/sh\nexec '${corvi}' "$@"\n`, { mode: 0o755 }),
  );
};

/** Make `folder` what a server finds beside itself once it is installed: the terminal host, Corvi's parts for the
 * harnesses, and `corvi` for the terminals. What it had is replaced, so that a folder that is kept goes along with the
 * build. Answers the variable that says so. */
export const besideIn = async (folder: string, corvi = CORVI): Promise<Record<string, string>> => {
  await placeCorvi(folder, corvi);
  await replace(join(folder, HOST_PROGRAM), (path) =>
    symlink(hostProgram(), path).catch(() => cp(hostProgram(), path)),
  );
  await replace(join(folder, "integrations"), (path) =>
    symlink(join(CHECKOUT, "integrations"), path).catch(() =>
      cp(join(CHECKOUT, "integrations"), path, { recursive: true }),
    ),
  );
  return { CORVI_PROGRAMS: folder };
};

if (import.meta.main)
  await buildCorvi().catch((failure: unknown) => {
    console.error(failure instanceof Refusal ? failure.message : failure);
    process.exit(1);
  });
