/**
 * Installs the macOS app: a bundle with Corvi's programs.
 *
 *   Contents/MacOS/<name>                 the window
 *   Contents/Resources/programs           every program, the window too (`@corvi/desktop-blood/node/parts`)
 *
 * Two ways to replace a bundle, and the difference is who asked (see `InstallTarget`). From a
 * terminal the installer is not the app, so it quits the installed app first and opens the new
 * build afterwards. From the app itself — the update's last step — quitting would end the server
 * that step runs in, so the bundle is replaced under the running app instead and the
 * app's own restart loads it. Either way the terminal host is not the app: it outlives both, so the
 * shells survive a reinstall. See docs/manual/install.md.
 */
import { chmod, copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ID, PRODUCT } from "@corvi/configuration/node";
import { placeParts } from "@corvi/desktop-blood/node/parts";
import { isAppProcess } from "./app-process.ts";
import { sh } from "./exec.ts";
import { oldApp, openAfter } from "./old-app.ts";

const NAME = PRODUCT;
/** The bundle identifier macOS keys permissions, notifications and Apple Events by. */
const BUNDLE_ID = "nl.wwbakker.corvi";

/** What a reinstall replaces, and whether the app comes back on its own. */
export type InstallTarget = {
  /** The bundle to replace: the installed one, or the copy the app is running from. */
  readonly bundle: string;
  /** Quit the installed app first and open the new build afterwards — a terminal run. False when
   * the app asked for itself: it is running, and its **Restart now** loads the new build. */
  readonly relaunch: boolean;
};

/** The bundle a terminal run installs. */
export const installedBundle = (): string => join(homedir(), "Applications", `${NAME}.app`);

/** A bundle's name — its directory's, which is also that of the executable inside it: a copy that renamed itself (`scripts/sandbox.ts`) keeps its name across a reinstall. */
const nameOf = (bundle: string): string => basename(bundle, ".app");

/** Whatever this app needs the user to be told about the microphone: macOS refuses the request
 * outright, with no prompt, unless the bundle declares why. */
const micUsage = (name: string): string =>
  `${name} asks for the microphone on behalf of whatever is running in its terminal — a voice extension, for instance — the same way any terminal app does.`;

/** What macOS has to be told as well before a program in a terminal may ask for one of these: without it, it ends that
 * program. */
const terminalUsage = (name: string, what: string): string =>
  `A program that runs in a terminal of ${name} asks for ${what}.`;

/** The Dock icon, from the same SVG everything else is drawn from. Skipped when `rsvg-convert`
 * is missing: an app with the wrong icon still works, and refusing to build would be theatre. */
async function icon(into: string): Promise<string | null> {
  const iconset = join(into, `${ID}-icon.iconset`);
  await rm(iconset, { recursive: true, force: true });
  await sh(["mkdir", "-p", iconset]);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const [scale, suffix] of [
      [1, ""],
      [2, "@2x"],
    ] as const) {
      const r = await sh([
        "rsvg-convert",
        "-w",
        String(size * scale),
        "-h",
        String(size * scale),
        "assets/icon.svg",
        "-o",
        join(iconset, `icon_${size}x${size}${suffix}.png`),
      ]);
      if (r.code !== 0) return null;
    }
  }
  const icns = join(into, "icon.icns");
  const made = await sh(["iconutil", "-c", "icns", iconset, "-o", icns]);
  return made.code === 0 ? icns : null;
}

/** The bundle's executable: the window. An older Corvi ran its server on it as well (see `app-process.ts`). */
const executableOf = (bundle: string): string => join(bundle, "Contents", "MacOS", nameOf(bundle));

/** The app's own processes, by pid: the bundle's executable, and flags at most. */
async function appPids(bundle: string): Promise<number[]> {
  const executable = executableOf(bundle);
  const listed = await sh(["ps", "-axo", "pid=,command="]);
  if (listed.code !== 0) return [];
  return listed.stdout.split("\n").flatMap((line) => {
    const found = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (found === null) return [];
    const pid = Number(found[1]);
    return Number.isInteger(pid) && isAppProcess(found[2] ?? "", executable) ? [pid] : [];
  });
}

/** Whether the app is running, without asking macOS for permission to look. */
async function running(bundle: string): Promise<boolean> {
  return (await appPids(bundle)).length > 0;
}

/**
 * Quit it, the way the Dock would: an Apple Event, so the app stops the server it started rather
 * than leaving it orphaned. Addressed by path, not by bundle identifier — a sandbox copy carries
 * another identifier, and `tell application id` goes to whichever bundle the system resolves.
 *
 * The fallback signals the app's own pids only: the server of an older Corvi shares the bundle's executable, and so does its
 * terminal host, which is meant to outlive the app.
 */
async function quit(bundle: string): Promise<void> {
  await sh(["osascript", "-e", `tell application ${JSON.stringify(bundle)} to quit`]);
  for (let i = 0; i < 30 && (await running(bundle)); i++) await Bun.sleep(100);
  const left = await appPids(bundle);
  if (left.length === 0) return;
  await sh(["kill", "-TERM", ...left.map(String)]);
  for (let i = 0; i < 10 && (await running(bundle)); i++) await Bun.sleep(100);
  const stubborn = await appPids(bundle);
  if (stubborn.length > 0) await sh(["kill", "-KILL", ...stubborn.map(String)]);
}

/** The identifier a reinstall must not change. macOS keys permissions, notifications and Apple
 * Events by it, so a copy that carries its own — `scripts/sandbox.ts` gives one to keep the two
 * apart — would silently become the real app again, and every reinstall would keep writing the
 * same identifier into it. */
async function identifierOf(bundle: string): Promise<string> {
  const plist = join(bundle, "Contents", "Info.plist");
  if (!(await Bun.file(plist).exists())) return BUNDLE_ID;
  const read = await sh(["/usr/libexec/PlistBuddy", "-c", "Print :CFBundleIdentifier", plist]);
  const identifier = read.code === 0 ? read.stdout.trim() : "";
  return identifier || BUNDLE_ID;
}

const xml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** What macOS wants to know of an app. */
export const infoPlist = (name: string, identifier: string, hasIcon: boolean): string => {
  const texts = {
    CFBundleName: name,
    CFBundleDisplayName: name,
    CFBundleExecutable: name,
    CFBundleIdentifier: identifier,
    CFBundlePackageType: "APPL",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleShortVersionString: "1.0.0",
    CFBundleVersion: "1.0.0",
    LSMinimumSystemVersion: "15.0",
    NSPrincipalClass: "NSApplication",
    NSMicrophoneUsageDescription: micUsage(name),
    NSCameraUsageDescription: terminalUsage(name, "the camera"),
    NSAudioCaptureUsageDescription: terminalUsage(name, "the sound of this computer"),
    NSBluetoothAlwaysUsageDescription: terminalUsage(name, "Bluetooth"),
    ...(hasIcon ? { CFBundleIconFile: "icon.icns" } : {}),
  };
  const rows = Object.entries(texts).map(([key, text]) => `  <key>${key}</key><string>${xml(text)}</string>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    ...rows,
    "  <key>NSHighResolutionCapable</key><true/>",
    "</dict></plist>",
    "",
  ].join("\n");
};

/** Makes the bundle in the folder `out`, and answers where, and whether it has an icon. */
async function build(
  parts: readonly string[],
  out: string,
  name: string,
  identifier: string,
): Promise<{ readonly built: string; readonly drawn: boolean }> {
  const built = join(out, `${name}.app`);
  const resources = join(built, "Contents", "Resources");
  const programs = join(resources, "programs");
  await placeParts(parts, programs);
  await mkdir(dirname(executableOf(built)), { recursive: true });
  await copyFile(join(programs, "corvi-window"), executableOf(built));
  await chmod(executableOf(built), 0o755);
  const drawn = await icon(out);
  if (drawn !== null) await copyFile(drawn, join(resources, "icon.icns"));
  await writeFile(join(built, "Contents", "Info.plist"), infoPlist(name, identifier, drawn !== null));
  // Signed by nobody in particular: macOS runs no other program on Apple silicon, and a seal that does not fit is an app
  // that is "damaged".
  const signed = await sh(["codesign", "--force", "--sign", "-", built]);
  if (signed.code !== 0) throw new Error(`the app could not be signed: ${signed.stderr || signed.stdout}`);
  return { built, drawn: drawn !== null };
}

async function install(parts: readonly string[], target: InstallTarget): Promise<void> {
  // Beside the bundle, so the new app is moved into place instead of copied onto it: the move is a
  // rename, and a build that fails leaves the installed app exactly as it was.
  await mkdir(dirname(target.bundle), { recursive: true });
  const out = await mkdtemp(join(dirname(target.bundle), `.${ID}-app-build-`));
  try {
    const { built, drawn } = await build(
      parts,
      out,
      nameOf(target.bundle),
      await identifierOf(target.bundle),
    );

    // `open` on a running app only focuses it, so a rebuild would leave you looking at the old
    // one. Quit it first and start it afterwards — but only when this is a terminal run: the app
    // asking for its own reinstall is the app this would quit, and the step it runs in ends with it.
    const wasRunning = target.relaunch && (await running(target.bundle));
    if (wasRunning) await quit(target.bundle);

    await rm(target.bundle, { recursive: true, force: true });
    await rename(built, target.bundle);
    // Finder caches bundles by path and date; touching it makes the new icon appear now.
    await sh(["touch", target.bundle]);

    console.log(`installed: ${target.bundle}`);
    if (!drawn) console.log("  no icon: install librsvg for one (brew install librsvg)");
    if (target.relaunch) {
      await sh(["open", target.bundle]);
      console.log(
        wasRunning
          ? "  restarted: it was running, so it is running again — on the new build"
          : "  started: the new build is up (drag it to the Dock to keep it there)",
      );
    } else {
      const old = await oldApp();
      if (old !== undefined) openAfter(old, ["/usr/bin/open", target.bundle]);
      console.log(
        "  unchanged: this app keeps running the build it started with — its restart loads this one",
      );
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

async function uninstall(): Promise<void> {
  const bundle = installedBundle();
  if (!(await Bun.file(join(bundle, "Contents", "Info.plist")).exists())) {
    console.log(`not installed: ${bundle}`);
    return;
  }
  // Quit before removing: a running app whose bundle vanishes is a confusing thing to leave.
  if (await running(bundle)) await quit(bundle);
  await rm(bundle, { recursive: true, force: true });
  console.log(`removed: ${bundle}`);
}

export { install, uninstall };
