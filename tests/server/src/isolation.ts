/** What keeps a server under test away from the computer and the accounts of whoever runs the suite. */
import { existsSync } from "node:fs";
import { mkdir, readdir, symlink } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { serverEnv, withHarnessStandIns } from "@corvi/test-support/server";
import { standIn } from "./programs.ts";

/** Programs that change this computer, act with the user's account, or start a real agent: a server has
 * them only as a stand-in that a test makes. */
const OUT_OF_REACH = [
  ...["systemctl", "loginctl", "poweroff", "shutdown", "halt", "reboot", "osascript", "tailscale", "adb"],
  ...["gh", "az", "acli"],
  ...["pi", "claude", "opencode", "agy", "omarchy-agent-account-home"],
  // An installed Corvi, and what opens a file or page on the screen.
  ...["corvi", "open", "xdg-open", "gio", "idea", "code"],
];

/** What a server gets of the environment of whoever runs the suite: nothing that lets it into an account,
 * a session or a screen. */
const PASSED_ON =
  /^(PATH|LANG|LC_\w+|TERM|TMPDIR|SHELL|USER|LOGNAME|TZ|CI|GIT_CONFIG_\w+|NODE_\w+|BUN_\w+|CORVI_TEST_\w+)$/;

const programsOf = (root: string): string => join(root, "programs");

/** Where the stand-ins for the commands that power a computer off note each call. */
export const powerOffCalls = (root: string): string => join(root, "power-off.calls");
/** While this file is there, those commands fail. */
export const powerOffDenied = (root: string): string => join(root, "power-off.denied");

/** Make the programs a server in `root` finds: those of this computer but for the ones above, and
 * stand-ins for the commands that power it off. Done once for a folder. */
export const isolate = async (root: string): Promise<void> => {
  const folder = programsOf(root);
  if (existsSync(folder)) return;
  await mkdir(folder, { recursive: true });
  const seen = new Set(OUT_OF_REACH);
  for (const from of (process.env.PATH ?? "").split(delimiter).filter((entry) => entry.startsWith("/")))
    for (const name of await readdir(from).catch((): string[] => [])) {
      if (seen.has(name)) continue;
      seen.add(name);
      await symlink(join(from, name), join(folder, name));
    }
  for (const name of ["systemctl", "osascript"])
    await standIn(
      root,
      name,
      `echo "${name} $*" >> '${powerOffCalls(root)}'
[ ! -e '${powerOffDenied(root)}' ] || { echo "Access denied" >&2; exit 1; }`,
    );
};

/** The environment of everything that belongs to the server in `root`, a `corvi` command included. */
export const environment = (root: string, extra: Record<string, string> = {}): Record<string, string> => {
  const env = serverEnv(root, {
    HOME: join(root, "home"),
    PATH: [join(root, "bin"), withHarnessStandIns(root, programsOf(root))].join(delimiter),
    // Also when whoever runs the suite has them set: the speech program and the Android app are there.
    XDG_DATA_HOME: join(root, "data"),
    XDG_CONFIG_HOME: join(root, "home", ".config"),
    // It is not the installed app, and a command that is found in another way has no system to talk to.
    CORVI_APP_KIND: "",
    DBUS_SYSTEM_BUS_ADDRESS: "unix:path=/nonexistent",
    ...extra,
  });
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && (entry[1] !== process.env[entry[0]] || PASSED_ON.test(entry[0])),
    ),
  );
};
