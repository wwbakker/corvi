/**
 * Installs the Windows app: Corvi's programs in a folder, and a `corvi.cmd` launcher.
 *
 *   %LOCALAPPDATA%\corvi\app          the programs (`@corvi/window/node/parts`)
 *   %LOCALAPPDATA%\corvi\bin\corvi.cmd  `corvi start` opens the window; every other command controls Corvi
 *
 * A Corvi that runs goes on with the programs it started with, and an install is what its next start opens.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { placeParts } from "@corvi/window/node/parts";
import { dataDir, ID, stateDir } from "./names.ts";

/** Where the programs are put. */
export const appFolder = (): string => join(dataDir(), "app");

export const launcherPath = (): string => join(dataDir(), "bin", `${ID}.cmd`);

/** What `corvi` is on Windows. It finds the programs from its own place, and has no path in it: `cmd` reads a file in the code
 * page of the console, where a name with an accent would be another one. `shift` leaves `%*` as it is, so the words after
 * `start` are gathered one by one. */
export const LAUNCHER = `@echo off\r
setlocal DisableDelayedExpansion\r
rem Corvi, as 'bun run app:install' put it in the folder beside this one. 'corvi start' opens the window,\r
rem which starts a server of its own and stops it again on Exit; every other command goes to the Corvi that runs.\r
set "APP=%~dp0..\\app"\r
if "%~1"=="start" goto start\r
"%APP%\\corvi.exe" %*\r
exit /b %ERRORLEVEL%\r
:start\r
set "WORDS="\r
:more\r
shift\r
if "%~1"=="" goto open\r
set WORDS=%WORDS% %1\r
goto more\r
:open\r
"%APP%\\corvi-window.exe" %WORDS%\r
exit /b %ERRORLEVEL%\r
`;

async function place(path: string, text: string): Promise<void> {
  const fresh = `${path}.${process.pid}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(fresh, text);
  await rename(fresh, path);
}

export async function install(parts: readonly string[]): Promise<void> {
  const app = appFolder();
  await placeParts(parts, app);
  const launcherFile = launcherPath();
  await place(launcherFile, LAUNCHER);
  console.log(`installed: ${launcherFile}`);
  console.log(`  launcher: ${launcherFile}`);
  console.log(`  programs: ${app}`);
  console.log(`  add ${dirname(launcherFile)} to PATH to run corvi from a terminal`);
}

export async function uninstall(): Promise<void> {
  const app = appFolder();
  const launcherFile = launcherPath();
  if (!existsSync(app) && !existsSync(launcherFile)) {
    console.log(`not installed: ${launcherFile}`);
    return;
  }
  await rm(launcherFile, { force: true });
  await rm(app, { recursive: true, force: true });
  // What an install moved aside because it ran.
  for (const name of await readdir(dirname(app)))
    if (name.startsWith(`${basename(app)}.old-`))
      await rm(join(dirname(app), name), { recursive: true, force: true }).catch(() => undefined);
  console.log(`removed: ${launcherFile}`);
  console.log(`removed: ${app}`);
  console.log(`your changes and settings are untouched, and the logs are in ${stateDir()}`);
}
