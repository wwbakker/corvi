/**
 * Installs the app: Corvi's window and the server behind it, built from this checkout.
 *
 *   bun run app:install
 *   bun run app:uninstall
 *   bun run app:run        — the same window straight from the checkout, nothing installed
 *
 * The update of an installed Corvi runs `app:install` in the checkout with the new version, or on macOS
 * `install --in-place <bundle>`: the app is calling, so it replaces that bundle without quitting it (see `--in-place`
 * below). An installed Corvi of an older version does the same, so these commands and what they put where the app starts
 * from stay as they are.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { askedOf, USAGE } from "./asked.ts";
import { sh } from "./exec.ts";
import { isLinux, isMac } from "./names.ts";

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
  // Only now: before `bun install` these packages may not be there.
  const { withInstallSettings } = await import("@corvi/blood/node/blood");
  const { buildParts } = await import("@corvi/window/node/parts");
  return withInstallSettings(buildParts).catch((failure: unknown) => {
    console.error(failure instanceof Error ? failure.message : failure);
    return giveUp("Corvi could not be built; what was installed is as it was");
  });
}

const asked = askedOf(process.argv.slice(2));

if (asked.to === "help") {
  console.log(USAGE);
  process.exit(0);
}
if (asked.to === "refuse") {
  console.error(`${asked.why}\n${USAGE}`);
  process.exit(2);
}
if (!isMac && !isLinux) {
  console.error("unsupported platform: the app is built for macOS and Linux");
  process.exit(1);
}

if (asked.to === "install") {
  /** `--in-place <bundle>`: the app itself is asking, and that bundle is the one it runs from. The
   * installer replaces it and leaves the app running — quitting it here would end the server that the
   * update step runs in, before it can journal its own outcome; the app's
   * **Restart now** relaunches into the new build. Without the flag this is a terminal run: quit the
   * installed app, replace it, and open it again on the new build. */
  const into = asked.inPlace === undefined ? undefined : resolve(asked.inPlace);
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
} else {
  if (isMac) await (await import("./mac.ts")).uninstall();
  else await (await import("./linux.ts")).uninstall();
  const { INSTALL_CACHE } = await import("@corvi/blood/node/blood");
  if (existsSync(INSTALL_CACHE)) {
    await rm(INSTALL_CACHE, { recursive: true });
    console.log(`removed: ${INSTALL_CACHE}`);
  }
}
