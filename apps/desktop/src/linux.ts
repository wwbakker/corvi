/**
 * Installs the Linux app: Corvi's programs in a folder, a launcher, a desktop entry and an icon.
 *
 *   ~/.local/share/corvi/app              the programs (`@corvi/window/node/parts`)
 *   ~/.local/bin/corvi                    `corvi start` opens the window; every other command controls Corvi
 *   ~/.local/share/applications           the entry that the launcher of the desktop shows
 *   ~/.local/share/icons/hicolor          its icon
 *
 * A Corvi that runs goes on with the programs it started with, and an install is what its next start opens.
 */
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { placeParts } from "@corvi/window/node/parts";
import { sh } from "./exec.ts";
import { dataDir, ID, PRODUCT, stateDir } from "./names.ts";

const local = (...path: readonly string[]): string => join(homedir(), ".local", ...path);
const LAUNCHER = local("bin", ID);
const ENTRY = local("share", "applications", `${ID}.desktop`);
const ICONS = local("share", "icons", "hicolor");
/** `$XDG_DATA_HOME` is where an installed program's own files go. */
const APP = join(dataDir(), "app");

/** The sizes of a PNG icon that a theme has; the desktop scales the nearest one. */
const ICON_SIZES = [16, 32, 48, 64, 128, 256, 512];

/** The icon, and the one that the tray shows when something waits for the user. */
const ICON_NAMES = [ID, `${ID}-waiting`] as const;

const iconPath = (name: string, size: number): string =>
  join(ICONS, `${size}x${size}`, "apps", `${name}.png`);

/** With a dot at the top right, in the colour that the window gives to what waits (`warn` of its first theme). */
export const waitingIcon = (svg: string): string =>
  svg.replace(
    /<\/svg>\s*$/,
    '<circle cx="790" cy="234" r="190" fill="#ffcf5a" stroke="#000" stroke-width="48"/></svg>\n',
  );

const refreshIcons = (): Promise<unknown> => sh(["gtk-update-icon-cache", "-f", "-t", ICONS]);

/** Draws the icon in every size. False when `rsvg-convert` is missing: an app without an icon still works. */
async function icons(): Promise<boolean> {
  if (Bun.which("rsvg-convert") === null) return false;
  const folder = await mkdtemp(join(tmpdir(), "icons-"));
  try {
    const own = await Bun.file("assets/icon.svg").text();
    for (const [name, svg] of [
      [ICON_NAMES[0], own],
      [ICON_NAMES[1], waitingIcon(own)],
    ] as const) {
      const drawing = join(folder, `${name}.svg`);
      await writeFile(drawing, svg);
      for (const size of ICON_SIZES) {
        const path = iconPath(name, size);
        await mkdir(dirname(path), { recursive: true });
        const drawn = await sh(["rsvg-convert", "-w", String(size), "-h", String(size), drawing, "-o", path]);
        if (drawn.code !== 0) {
          console.error(drawn.stderr || drawn.stdout);
          return false;
        }
      }
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  await refreshIcons();
  return true;
}

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** What `corvi` is on this computer, with the programs in the folder `app`. */
export const launcher = (app: string): string => `#!/bin/sh
# Corvi, as 'bun run app:install' put it in the folder below. 'corvi start' opens the window, which starts a server of its
# own and stops it again on Exit; 'corvi start --help' has its options. Every other command goes to the Corvi that runs: see
# 'corvi --help'.
APP=${quoted(app)}
if [ "\${1:-}" = start ]; then
  shift
  exec "$APP/corvi-window" "$@"
fi
exec "$APP/corvi" "$@"
`;

/** Its class is the window's application id, by which the desktop knows whose window it is. Starting it again brings the open
 * window forward, so another one is an action of its own. */
export const desktopEntry = (command: string): string => `[Desktop Entry]
Type=Application
Name=${PRODUCT}
Comment=A local dashboard for a change: worktrees, pull requests, tickets and builds
Exec="${command}" start
Icon=${ID}
Terminal=false
Categories=Development;IDE;
StartupWMClass=${ID}
StartupNotify=true
Actions=new-window;

[Desktop Action new-window]
Name=New window
Exec="${command}" start --another
`;

/** Replaced whole: a shell reads a script while it runs it. */
async function place(path: string, text: string, mode: number): Promise<void> {
  const fresh = `${path}.${process.pid}`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(fresh, text);
  await chmod(fresh, mode);
  await rename(fresh, path);
}

/** The launcher that an Electron Corvi leaves, and that starts a program of the checkout. */
const isOld = (text: string): boolean => text.includes("ELECTRON=");

export const unfinishedLauncher = (checkout: string): string => `#!/bin/sh
# Corvi got its new code, and could not be built from it yet. The next 'bun run app:install' replaces this file.
MESSAGE=${quoted(`Corvi was updated, but not built yet. Run "bun run app:install" in ${checkout}: it says what is missing.`)}
echo "$MESSAGE" >&2
[ "\${1:-}" = start ] && command -v notify-send >/dev/null && notify-send --app-name=${PRODUCT} ${PRODUCT} "$MESSAGE"
exit 1
`;

/** After a build that failed. What was installed goes on as it was, but an Electron Corvi ran from the checkout, where its
 * programs are no more: its launcher says so then. */
export async function leaveNote(): Promise<void> {
  const there = await Bun.file(LAUNCHER)
    .text()
    .catch(() => "");
  if (isOld(there)) await place(LAUNCHER, unfinishedLauncher(resolve(".")), 0o755);
}

export async function install(parts: readonly string[]): Promise<void> {
  await placeParts(parts, APP);
  await place(LAUNCHER, launcher(APP), 0o755);
  await place(ENTRY, desktopEntry(LAUNCHER), 0o644);
  const drawn = await icons();
  console.log(`installed: ${ENTRY}`);
  console.log(`  launcher: ${LAUNCHER}`);
  console.log(`  programs: ${APP}`);
  if (!drawn) console.log("  no icon:  install librsvg for one (sudo pacman -S librsvg)");
  console.log("  it can take a moment before your desktop's launcher shows it");
}

export async function uninstall(): Promise<void> {
  if (!(await Bun.file(ENTRY).exists()) && !(await Bun.file(LAUNCHER).exists())) {
    console.log(`not installed: ${ENTRY}`);
    return;
  }
  await rm(ENTRY, { force: true });
  await rm(LAUNCHER, { force: true });
  await rm(APP, { recursive: true, force: true });
  for (const name of ICON_NAMES)
    for (const size of ICON_SIZES) await rm(iconPath(name, size), { force: true });
  await refreshIcons();
  console.log(`removed: ${ENTRY}`);
  console.log(`removed: ${LAUNCHER}`);
  console.log(`removed: ${APP}`);
  console.log(`your changes and settings are untouched, and the logs are in ${stateDir()}`);
}
