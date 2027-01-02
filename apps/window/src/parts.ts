/**
 * The programs that make up Corvi, in one folder: the window looks beside itself for the server, and the server beside itself
 * for the terminal host and for what the harnesses load. `bun run app:run` opens the window in such a folder, and the
 * installer fills one with the same.
 */
import { spawnSync } from "node:child_process";
import { copyFile, cp, lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal } from "@corvi/blood/node/blood";
import { buildProgram } from "@corvi/server/node/program";
import { hostProgram } from "@corvi/terminal-host/node/host-identity";
import { buildWindow } from "./window-program.ts";

const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));
const OUT = fileURLToPath(new URL("../out", import.meta.url));
/** The window as it is built, and as it is called in the folder. */
export const WINDOW = join(OUT, process.platform === "win32" ? "corvi-window.exe" : "corvi-window");

/** What each harness loads from Corvi. */
const FOR_HARNESSES = ["antigravity", "claude", "opencode", "pi"];
/** What is in them for whoever works on them. */
const LEFT_OUT = new Set(["AGENTS.md", "node_modules", "test"]);

/** Build every program, and answer the files that belong in the folder. */
export const buildParts = async (): Promise<readonly string[]> => {
  const server = join(OUT, process.platform === "win32" ? "corvi.exe" : "corvi");
  const window = await buildWindow(WINDOW);
  await buildProgram("corvi_server.main", server);
  const host = spawnSync("bun", ["run", "build:host"], {
    cwd: CHECKOUT,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (host.status !== 0) throw new Refusal("the terminal host could not be built");
  return [...window, server, hostProgram()];
};

/** The same on Windows, where a program that runs can be renamed, but not replaced or deleted. So what was there goes to a
 * folder beside it, which the next install removes when nothing in it runs any more. When one of them cannot be moved, all
 * are put back: programs of two versions do not fit each other. */
const swapOnWindows = async (names: readonly string[], fresh: string, folder: string): Promise<void> => {
  const old = `${basename(folder)}.old-`;
  for (const name of await readdir(dirname(folder)))
    if (name.startsWith(old))
      await rm(join(dirname(folder), name), { recursive: true, force: true }).catch(() => undefined);
  const aside = await mkdtemp(join(dirname(folder), old));
  const undo: (() => Promise<void>)[] = [];
  const move = async (from: string, to: string): Promise<void> => {
    await rename(from, to);
    undo.unshift(() => rename(to, from));
  };
  try {
    for (const name of names) {
      const place = join(folder, name);
      if ((await lstat(place).catch(() => undefined)) !== undefined) await move(place, join(aside, name));
      await move(join(fresh, name), place);
    }
  } catch (failure) {
    for (const back of undo) await back();
    throw failure;
  } finally {
    await rm(aside, { recursive: true, force: true }).catch(() => undefined);
  }
};

/** Put the parts in `folder`, which is Corvi's own: what does not belong there goes. Every one is replaced whole, so that
 * a Corvi that runs there goes on, and one that starts meanwhile finds all of them. */
export const placeParts = async (parts: readonly string[], folder: string): Promise<void> => {
  await mkdir(dirname(folder), { recursive: true });
  // Beside it, so that a rename puts each of them in its place.
  const fresh = await mkdtemp(`${folder}.`);
  try {
    for (const path of parts) await copyFile(path, join(fresh, basename(path)));
    for (const name of FOR_HARNESSES)
      await cp(join(CHECKOUT, "integrations", name), join(fresh, "integrations", name), {
        recursive: true,
        filter: (path) => !LEFT_OUT.has(basename(path)),
      });
    await writeFile(join(fresh, "checkout"), `${resolve(CHECKOUT)}\n`);
    await mkdir(folder, { recursive: true });
    const names = await readdir(fresh);
    if (process.platform === "win32") await swapOnWindows(names, fresh, folder);
    else
      for (const name of names) {
        const place = join(folder, name);
        const there = await lstat(place).catch(() => undefined);
        // A folder cannot be renamed over another one.
        if (there?.isDirectory() === true) await rename(place, join(fresh, `${name}.old`));
        await rename(join(fresh, name), place);
      }
    for (const name of await readdir(folder))
      if (!names.includes(name)) await rm(join(folder, name), { recursive: true, force: true });
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
};
