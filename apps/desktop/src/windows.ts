/**
 * Installs the Windows app: Corvi's programs in a folder, and a `corvi.cmd` launcher.
 *
 *   %LOCALAPPDATA%\corvi\app          the programs (`@corvi/window/node/parts`)
 *   %LOCALAPPDATA%\corvi\bin\corvi.cmd  `corvi start` opens the window; every other command controls Corvi
 *
 * A Corvi that runs goes on with the programs it started with, and an install is what its next start opens.
 */
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { placeParts } from "@corvi/window/node/parts";
import { dataDir, ID, stateDir } from "./names.ts";

/** Where the programs are put. */
export const appFolder = (): string => join(dataDir(), "app");

export const launcherPath = (): string => join(dataDir(), "bin", `${ID}.cmd`);

/** What `corvi` is on Windows, with the programs in `app`. */
export const launcher = (app: string): string => `@echo off\r
setlocal\r
rem Corvi, as 'bun run app:install' put it in the folder below. 'corvi start' opens the window,\r
rem which starts a server of its own and stops it again on Exit; every other command goes to the Corvi that runs.\r
set "APP=${app.replaceAll("%", "%%")}"\r
if not "%~1"=="start" goto other\r
shift\r
if exist "%APP%\\corvi-window.exe" (\r
  "%APP%\\corvi-window.exe" %*\r
) else (\r
  call "%APP%\\corvi-window.cmd" %*\r
)\r
exit /b %ERRORLEVEL%\r
:other\r
if exist "%APP%\\corvi.exe" (\r
  "%APP%\\corvi.exe" %*\r
) else (\r
  call "%APP%\\corvi.cmd" %*\r
)\r
exit /b %ERRORLEVEL%\r
`;

async function place(path: string, text: string): Promise<void> {
  const fresh = `${path}.${process.pid}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(fresh, text);
  await rm(path, { force: true });
  await rename(fresh, path);
}

export async function install(parts: readonly string[]): Promise<void> {
  const app = appFolder();
  await placeParts(parts, app);
  const launcherFile = launcherPath();
  await place(launcherFile, launcher(app));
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
  console.log(`removed: ${launcherFile}`);
  console.log(`removed: ${app}`);
  console.log(`your changes and settings are untouched, and the logs are in ${stateDir()}`);
}
