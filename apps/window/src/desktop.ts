/** A desktop that nobody sees, to use or measure the window on (Linux): sway without a screen, with a bus of its own. */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** How large it is, in points, of which each is one of its pictures too. */
export const WIDTH = 1400;
export const HEIGHT = 900;

/** A session bus that starts no programs: it names no folders of services. gvfs and the document portal, which a usual one starts
 * when they are asked for, mount in the folder that is removed at the end, and let go only after the bus has ended. */
const busAt = (address: string): string => `<busconfig>
  <type>session</type>
  <listen>${address}</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`;

/** Says that this program was asked to stop, and by which signal. */
export const stopping = new AbortController();

/** Refuses a computer that cannot have this desktop, before anything is built or started for it. */
export const requireDesktop = (): void => {
  if (process.platform !== "linux") throw new Error("the desktop that nobody sees is sway's, so Linux only");
  for (const program of ["sway", "grim"])
    if (Bun.which(program) === null) throw new Error(`this needs ${program}, which is not installed`);
};

/** From now on a signal does not end this program at once: what it waits for with `rest` fails, so that what it started is ended. */
export const stopOnSignals = (): void => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => stopping.abort(new Error(`stopped by ${signal}`)));
};

/** Waits, and fails once this program was asked to stop. */
export const rest = async (ms: number): Promise<void> => {
  await sleep(ms, undefined, { signal: stopping.signal }).catch(() => stopping.signal.throwIfAborted());
};

export const until = async (
  what: string,
  is: () => boolean | Promise<boolean>,
  ms: number,
): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await is())) {
    if (Date.now() > end) throw new Error(`${what} did not come within ${ms / 1000} seconds`);
    await rest(50);
  }
};

/** Ask a program to end, and wait until it has. */
export const ended = async (child: ChildProcess | undefined): Promise<void> => {
  // One that could not be started has no process, and says nothing more.
  if (child?.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("close", done));
  child.kill();
  await gone;
};

export interface Desktop {
  /** A folder that goes when the desktop does. */
  readonly directory: string;
  /** What a program needs to be on this desktop, over what it was made with. */
  readonly env: NodeJS.ProcessEnv;
}

/** Use a desktop, whose programs have the variables of `own` but those of the desktop that you look at. What `use` starts on it, it
 * ends. */
export const withDesktop = async <T>(
  own: NodeJS.ProcessEnv,
  use: (desktop: Desktop) => Promise<T>,
): Promise<T> => {
  const directory = await mkdtemp(join(tmpdir(), "blood-window-"));
  const {
    WAYLAND_DISPLAY: _w,
    DISPLAY: _d,
    SWAYSOCK: _s,
    HYPRLAND_INSTANCE_SIGNATURE: _h,
    DBUS_SESSION_BUS_ADDRESS: _b,
    ...others
  } = own;
  const env: NodeJS.ProcessEnv = {
    ...others,
    XDG_RUNTIME_DIR: directory,
    WLR_BACKENDS: "headless",
    WLR_LIBINPUT_NO_DEVICES: "1",
  };
  let bus: ChildProcess | undefined;
  let desktop: ChildProcess | undefined;
  try {
    const config = join(directory, "sway.conf");
    await writeFile(
      config,
      `output HEADLESS-1 resolution ${WIDTH}x${HEIGHT} position 0 0\ndefault_border none\nxwayland disable\n`,
    );
    if (Bun.which("dbus-daemon") !== null) {
      const socket = join(directory, "bus");
      env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${socket}`;
      const rules = join(directory, "bus.conf");
      await writeFile(rules, busAt(env.DBUS_SESSION_BUS_ADDRESS));
      bus = spawn("dbus-daemon", [`--config-file=${rules}`, "--nofork"], { env, stdio: "ignore" });
      await until("the bus", () => existsSync(socket), 10_000);
    }
    desktop = spawn("sway", ["-c", config], { env, stdio: "ignore" });
    const isMissing = new Promise<never>((_, fail) => desktop?.once("error", fail));
    // It makes the one for `swaymsg` a moment after the one for windows.
    let socket: string | undefined;
    const isUp = async (): Promise<boolean> => {
      socket = (await readdir(directory)).find((name) => name.startsWith("sway-ipc."));
      return socket !== undefined && existsSync(join(directory, "wayland-1"));
    };
    await Promise.race([until("sway", isUp, 10_000), isMissing]);
    return await use({
      directory,
      env: { ...env, WAYLAND_DISPLAY: "wayland-1", SWAYSOCK: join(directory, socket ?? "") },
    });
  } finally {
    await ended(desktop);
    await ended(bus);
    await rm(directory, { recursive: true, force: true });
  }
};
