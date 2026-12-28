/**
 * Installs the app: Corvi's window and the server behind it, built from this checkout.
 *
 *   bun run app:install
 *   bun run app:uninstall
 *   bun run app:run        — the same window straight from the checkout, nothing installed
 *   bun run electron:install — only the Electron binary that tests run on
 *
 * The update of an installed Corvi runs `app:install` in the checkout with the new version, or on macOS
 * `install --in-place <bundle>`: the app is calling, so it replaces that bundle without quitting it (see `--in-place`
 * below). An installed Corvi of an older version does the same, so these commands and what they put where the app starts
 * from stay as they are.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { isLinux, isMac } from "@corvi/configuration/node";
import {
  electronBinaryVersion,
  electronPackageVersion,
  installedElectron,
  type ElectronPackage,
} from "./electron/binary.ts";
import { sh } from "./exec.ts";

/** Why the downloaded binary cannot serve this package, or `undefined` when it can. An upgrade
 * can leave the previous package's binary behind, and it starts the app and the tests on the
 * runtime that was just replaced. */
const electronMismatch = (electron: ElectronPackage): string | undefined => {
  const binary = electronBinaryVersion(electron);
  const expected = electronPackageVersion(electron);
  if (binary === expected) return undefined;
  return `the Electron binary is ${binary ?? "not downloaded"} but the electron package is ${expected ?? "of unknown version"}`;
};

/** The Electron binary this checkout installed, in the platform's own layout
 * (apps/desktop/src/electron/binary.ts). Electron downloads it lazily, so a fresh
 * `bun install` can leave it missing until first use; installing is where that belongs, with the
 * error visible, rather than at the first click of the app. */
async function ensureElectron(): Promise<void> {
  const electron = installedElectron();
  if (electron === undefined) {
    console.error("electron is not installed — run `bun install` first");
    process.exit(1);
  }
  const mismatch = electronMismatch(electron);
  if (existsSync(electron.binary) && mismatch === undefined) return;
  console.log(
    mismatch === undefined
      ? "downloading the Electron binary (first use of this checkout)…"
      : `${mismatch} — downloading the Electron binary again…`,
  );
  const downloaded = await sh(["bun", electron.installer]);
  if (downloaded.code !== 0 || !existsSync(electron.binary)) {
    console.error(downloaded.stderr || downloaded.stdout);
    console.error("could not download Electron — the app cannot start");
    process.exit(1);
  }
  const after = electronMismatch(electron);
  if (after !== undefined) {
    console.error(`${after} after downloading — the binary cannot run this package`);
    process.exit(1);
  }
}

/** The development files that the programs are built with on Linux, as `pkg-config` calls them. */
const LIBRARIES = [
  "wayland-client",
  "xcb",
  "xkbcommon",
  "freetype2",
  "harfbuzz",
  "fontconfig",
  "libcurl",
] as const;

/** What has to be installed before the programs can be built. */
const missing = (): readonly string[] => {
  const has = (program: string, ...args: readonly string[]): boolean =>
    spawnSync(program, args, { stdio: "ignore" }).status === 0;
  // Run rather than looked for: macOS has a `clang` that only says to install the real one.
  const clang = has("clang", "--version") ? [] : [isMac ? "Clang (run `xcode-select --install`)" : "Clang"];
  if (isMac) return clang;
  if (!has("pkg-config", "--version")) return [...clang, "pkg-config"];
  const libraries = LIBRARIES.filter((name) => !has("pkg-config", "--exists", name));
  return [...clang, ...libraries.map((name) => `the development files of ${name}`)];
};

/** Nothing is replaced when the build fails. */
async function giveUp(why: string): Promise<never> {
  console.error(why);
  if (isLinux) await (await import("./linux.ts")).leaveNote();
  process.exit(1);
}

/** Build all of it before anything is replaced: what fails here leaves the installed app as it was. */
async function build(): Promise<readonly string[]> {
  const installed = await sh(["bun", "install"]);
  if (installed.code !== 0) {
    console.error(installed.stderr || installed.stdout);
    return giveUp("could not install the dependencies of the build");
  }
  const lacking = missing();
  if (lacking.length > 0) {
    return giveUp(`Corvi cannot be built without:\n  ${lacking.join("\n  ")}\nSee docs/manual/install.md`);
  }
  console.log("building Corvi, which takes a few minutes the first time…");
  // Only now: before `bun install` this package may not be there.
  const { buildParts } = await import("@corvi/desktop-blood/node/parts");
  return buildParts().catch((failure: unknown) => {
    console.error(failure instanceof Error ? failure.message : failure);
    return giveUp("Corvi could not be built; what was installed is as it was");
  });
}

/** `--in-place <bundle>`: the app itself is asking, and that bundle is the one it runs from. The
 * installer replaces it and leaves the app running — quitting it here would end the server that the
 * update step runs in, before it can journal its own outcome; the app's
 * **Restart now** relaunches into the new build. Without the flag this is a terminal run: quit the
 * installed app, replace it, and open it again on the new build. */
const inPlace = (): string | undefined => {
  const at = process.argv.indexOf("--in-place");
  if (at === -1) return undefined;
  const given = process.argv[at + 1];
  if (given === undefined || given.startsWith("-")) {
    console.error("--in-place needs the bundle to replace");
    process.exit(1);
  }
  return resolve(given);
};

const command = process.argv[2];
const usage = (): void => {
  console.error("usage: bun apps/desktop/src/install.ts install [--in-place <bundle>]|uninstall|electron");
  process.exit(1);
};

if (command === "install") {
  if (!isMac && !isLinux) {
    console.error("unsupported platform: the app is built for macOS and Linux");
    process.exit(1);
  }
  const into = inPlace();
  if (into !== undefined && !isMac) {
    console.error("--in-place is macOS's: Linux installs a desktop entry and a launcher, not a bundle");
    process.exit(1);
  }
  const parts = await build();
  if (isMac) {
    const mac = await import("./mac.ts");
    await mac.install(parts, {
      bundle: into ?? mac.installedBundle(),
      relaunch: into === undefined,
    });
  } else await (await import("./linux.ts")).install(parts);
} else if (command === "uninstall") {
  if (isMac) await (await import("./mac.ts")).uninstall();
  else if (isLinux) await (await import("./linux.ts")).uninstall();
  else {
    console.error("unsupported platform: the app is built for macOS and Linux");
    process.exit(1);
  }
} else if (command === "electron") {
  await ensureElectron();
} else usage();
