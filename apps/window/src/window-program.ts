/** Builds the window's program. */
import { spawnSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal, runBlood } from "@corvi/blood/node/blood";
import { iconFont } from "./icons.ts";
import { findWgpu } from "./wgpu.ts";

/** The window's app package, where the compiler runs. */
export const APP = fileURLToPath(new URL("../app", import.meta.url));

/** The symbols that the window draws in a terminal itself. */
const SYMBOLS = fileURLToPath(new URL("../fonts/CorviSymbols.ttf", import.meta.url));

export const fetchPackages = (): Promise<void> => runBlood(["pkg", "fetch"], { cwd: APP, quiet: true });

export const requireClang = (): void => {
  if (spawnSync("clang", ["--version"], { stdio: "ignore" }).status !== 0)
    throw new Refusal("Clang 19 or newer is missing: install it with this system's package manager");
};

/** Build it at `program`, and put beside that what it looks for there. Answers the files that are there now. */
export const buildWindow = async (program: string): Promise<readonly string[]> => {
  requireClang();
  const wgpu = await findWgpu();
  await fetchPackages();
  await mkdir(dirname(program), { recursive: true });
  await runBlood(["build", "corvi_desktop.main", "-o", program], {
    cwd: APP,
    quiet: true,
    inside: wgpu.inside,
    env: { ...process.env, ...wgpu.env },
  });
  const needed = [SYMBOLS, await iconFont(), wgpu.library].filter((file) => file !== undefined);
  const beside = await Promise.all(
    needed.map(async (file) => {
      const place = join(dirname(program), basename(file));
      await copyFile(file, place);
      return place;
    }),
  );
  return [program, ...beside];
};
