/**
 * Uses the window with a pointer and a keyboard, on a desktop of its own that nobody sees (Linux).
 *
 *   bun apps/window/src/drive.ts --server http://127.0.0.1:43117 <<'STEPS'
 *   click 90 240
 *   key ctrl+f
 *   type one
 *   shot /tmp/found.png
 *   STEPS
 *
 * The steps, one on a line: `move x y`, `down`, `up`, `click x y [ctrl|shift]`, `right x y`, `wheel n`, `type words`,
 * `key [ctrl+|shift+|alt+]Name` (as XKB names it: Return, Escape, Down, F2, a), `wait seconds`, `shot file.png [pointer]`, `copy file`
 * (puts a file on the clipboard, as a file manager does), `copy-text words`, `run command` (a shell command, which has the
 * window's environment), `close` (closes the window, which stays in the tray when a bar runs there that has its icon), and with `--far` also `away` and `back`
 * (turn the second server off, and on again, which the first one finds by itself within half a minute). The desktop is 1400 by 900 points.
 * There is a keyboard only while a key is pressed: between keys the window is not in front, and a text cursor does not blink.
 * `run (wtype -s 9000 -k Shift_L >/dev/null 2>&1 &)` keeps one for nine seconds.
 * With `pointer` a picture has the pointer in it, for what that looks like there. So can the next one without, until something is drawn.
 * After every step it rests a moment, since the window answers when it is drawn; `now` before a step leaves that out. Before the
 * first step it rests two seconds, for what the window reads from the server; `now` before that one shows how Corvi opens.
 * A click only ends that, and presses nothing.
 *
 * The tests in `app/` press the same controls without a window, and are quicker. This is for what only a real one has:
 * what has the keyboard, what is under the pointer while the rows move, and how it looks.
 *
 * What it is used on has to be named. `--try` is this checkout on a sandbox server of its own, which goes when the steps
 * are done; with `--drawn` it is over made-up data, with something on every page. Or a server, one made to try things on
 * (`bun run sandbox:server`): every step is really done there, publishing included. Or a home folder that an app was
 * installed in to try it, whose window starts its own server:
 * `env -u XDG_DATA_HOME -u XDG_STATE_HOME HOME=<folder> bun run app:install`, and then `--home <folder>` here. With those two the
 * programs would go over your own Corvi, whatever `HOME` is. It needs `sway`, `wtype`, `grim` and `wl-copy`. With `dbus-daemon` the desktop has a bus of its own, on
 * which `run gdbus call --session …` finds the window's icon in the tray, and which starts no programs; without, it has none. Never yours.
 *
 * `--try --far` gives the sandbox a second server, whose workspace is in the column as one of another computer. `--try --far <commit>`
 * makes that an older Corvi, for what the window does when the other computer is not updated yet.
 *
 * `--bar` runs a bar there too (`bar.qml`, with `quickshell`), which draws the icon in the tray and its menu. Only then does Corvi stay when
 * the window is closed, and only with `--home` or `--try`: over a server that somebody else started it closes.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { farIn, SANDBOX, TO_TRY, triedOn, withSandbox } from "./server.ts";

const WIDTH = 1400;
const HEIGHT = 900;
const BUILD = fileURLToPath(new URL("build.ts", import.meta.url));
const BAR = fileURLToPath(new URL("bar.qml", import.meta.url));
const MANAGER = "zwlr_virtual_pointer_manager_v1";
const LEFT = 0x110;
const RIGHT = 0x111;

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

/** Says that this was asked to stop, and by which signal. */
const stopping = new AbortController();

/** What the steps wait for goes through this, and it fails once this was asked to stop. So a signal ends the steps as a failure does,
 * and what was started is ended too. */
const rest = async (ms: number): Promise<void> => {
  await sleep(ms, undefined, { signal: stopping.signal }).catch(() => stopping.signal.throwIfAborted());
};

const until = async (what: string, is: () => boolean | Promise<boolean>, ms: number): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await is())) {
    if (Date.now() > end) throw new Error(`${what} did not come within ${ms / 1000} seconds`);
    await rest(50);
  }
};

const words = (...values: readonly number[]): Buffer => {
  const out = Buffer.alloc(values.length * 4);
  for (const [i, value] of values.entries()) out.writeInt32LE(value | 0, i * 4);
  return out;
};

/** A string as Wayland sends it: its length with the closing zero, then its bytes, filled up to four. */
const text = (value: string): Buffer => {
  const bytes = Buffer.from(`${value}\0`);
  return Buffer.concat([words(bytes.length), bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
};

/** A pointer of the compositor's own protocol for one, spoken here because no small program does it. The objects:
 * 1 the display, 2 its registry, 3 the answer that the registry is complete, 4 the manager, 5 the pointer. */
class Pointer {
  private readonly socket: Socket;

  private constructor(socket: Socket) {
    this.socket = socket;
  }

  static async on(path: string): Promise<Pointer> {
    const socket = connect(path);
    const pointer = new Pointer(socket);
    let heard = Buffer.alloc(0);
    let manager: number | undefined;
    let isComplete = false;
    let failure: Error | undefined;
    socket.on("error", (error) => (failure = error));
    socket.on("data", (data: Buffer) => {
      heard = Buffer.concat([heard, data]);
      while (heard.length >= 8 && heard.length >= heard.readUInt16LE(6)) {
        const size = heard.readUInt16LE(6);
        const object = heard.readUInt32LE(0);
        const body = heard.subarray(8, size);
        if (object === 2 && body.toString("latin1", 8, 8 + body.readUInt32LE(4) - 1) === MANAGER)
          manager = body.readUInt32LE(0);
        if (object === 3) isComplete = true;
        heard = heard.subarray(size);
      }
    });
    pointer.ask(1, 1, words(2));
    pointer.ask(1, 0, words(3));
    await until(
      "sway's pointer",
      () => {
        if (failure !== undefined) throw failure;
        return isComplete;
      },
      10_000,
    );
    if (manager === undefined) throw new Error("this sway has no virtual pointer");
    pointer.ask(2, 0, Buffer.concat([words(manager), text(MANAGER), words(1, 4)]));
    pointer.ask(4, 0, words(0, 5));
    return pointer;
  }

  private ask(object: number, request: number, body: Buffer = Buffer.alloc(0)): void {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(object, 0);
    head.writeUInt16LE(request, 4);
    head.writeUInt16LE(8 + body.length, 6);
    this.socket.write(Buffer.concat([head, body]));
  }

  private async act(request: number, ...values: readonly number[]): Promise<void> {
    this.ask(5, request, words(...values));
    this.ask(5, 4);
    await rest(30);
  }

  private get now(): number {
    return Math.trunc(performance.now());
  }

  move(x: number, y: number): Promise<void> {
    return this.act(1, this.now, x, y, WIDTH, HEIGHT);
  }
  press(button: number, isDown: boolean): Promise<void> {
    return this.act(2, this.now, button, isDown ? 1 : 0);
  }
  wheel(notches: number): Promise<void> {
    this.ask(5, 5, words(0));
    return this.act(7, this.now, 0, notches * 15 * 256, notches);
  }
  close(): void {
    this.socket.destroy();
  }
}

const run = (program: string, args: readonly string[], env: NodeJS.ProcessEnv): string => {
  const { status, stdout, stderr, error } = spawnSync(program, args, { encoding: "utf8", env });
  if (status !== 0) throw new Error(`${program} ${args.join(" ")} failed: ${error?.message ?? stderr}`);
  return stdout;
};

const number = (value: string | undefined, step: string): number => {
  const it = Number(value);
  if (value === undefined || !Number.isFinite(it)) throw new Error(`"${step}" wants a number`);
  return it;
};

/** The steps that are about the second server. */
const isOfFar = (step: string): boolean => ["away", "back"].includes(step.replace(/^now /, ""));

/** Do a step. `sandbox` is the root of one with a second server. */
const act = async (
  step: string,
  pointer: Pointer,
  env: NodeJS.ProcessEnv,
  sandbox: string | undefined,
): Promise<void> => {
  const [verb = "", ...args] = step.split(/\s+/);
  const place = (): Promise<void> => pointer.move(number(args[0], step), number(args[1], step));
  switch (verb) {
    case "move":
      return place();
    case "down":
    case "up":
      return pointer.press(LEFT, verb === "down");
    case "click":
    case "right": {
      const button = verb === "click" ? LEFT : RIGHT;
      await place();
      // A key is held by a program that goes on while the pointer is pressed.
      const holding =
        args[2] === undefined
          ? undefined
          : spawn("wtype", ["-M", args[2], "-s", "300", "-m", args[2]], { env, stdio: "ignore" });
      const isLetGo = holding && new Promise((done) => holding.once("close", done));
      if (holding !== undefined) await rest(100);
      await pointer.press(button, true);
      await pointer.press(button, false);
      await isLetGo;
      return;
    }
    case "wheel":
      return pointer.wheel(number(args[0], step));
    case "type":
      run("wtype", ["-s", "50", "--", step.slice(5)], env);
      return;
    case "key": {
      const keys = (args[0] ?? "").split("+");
      const key = keys.pop() ?? "";
      // Its keyboard is new each time, and what it presses before the desktop knows it is lost.
      run("wtype", ["-s", "50", ...keys.flatMap((held) => ["-M", held]), "-k", key], env);
      return;
    }
    case "copy":
      // It stays for as long as the clipboard is its own, so nothing here waits for its output.
      spawnSync("wl-copy", ["--type", "text/uri-list", pathToFileURL(step.slice(5)).href], {
        env,
        stdio: "ignore",
      });
      return;
    case "copy-text":
      spawnSync("wl-copy", ["--", step.slice(10)], { env, stdio: "ignore" });
      return;
    case "close":
      run("swaymsg", ['[title="^Corvi"] kill'], env);
      return;
    case "away":
    case "back":
      if (sandbox === undefined) throw new Error(`${verb} is for --far`);
      run("bun", [SANDBOX, `--${verb}`, sandbox], env);
      return;
    case "wait":
      return rest(number(args[0], step) * 1000);
    case "shot":
      if (args[0] === undefined) throw new Error("shot wants the file to write");
      run("grim", args[1] === "pointer" ? ["-c", args[0]] : [args[0]], env);
      return;
    case "run":
      console.log(run("sh", ["-c", step.slice(4)], env).trimEnd());
      return;
    default:
      throw new Error(`unknown step "${step}"`);
  }
};

const ended = async (child: ChildProcess | undefined): Promise<void> => {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("close", done));
  child.kill();
  await gone;
};

/** Corvi as it is installed in the folder `home`, with nothing of whoever tries it: no accounts, and no Corvi of theirs. */
const installedIn = (
  home: string,
  env: NodeJS.ProcessEnv,
): readonly [string, readonly string[], NodeJS.ProcessEnv] => {
  if (resolve(home) === homedir()) throw new Error("that is your own home folder, with your own Corvi");
  const kept = ["PATH", "LANG", "XDG_RUNTIME_DIR", "WAYLAND_DISPLAY", "SWAYSOCK", "DBUS_SESSION_BUS_ADDRESS"];
  const own = Object.fromEntries(kept.map((name) => [name, env[name]]));
  return [
    join(resolve(home), ".local/bin/corvi"),
    ["start"],
    { ...own, HOME: resolve(home), SHELL: "/bin/bash" },
  ];
};

const main = async (given: readonly string[]): Promise<void> => {
  if (process.platform !== "linux") throw new Error("the desktop that nobody sees is sway's, so Linux only");
  const hasBar = given.includes("--bar");
  if (hasBar && Bun.which("quickshell") === null) throw new Error("--bar needs quickshell");
  if (hasBar && Bun.which("dbus-daemon") === null) throw new Error("--bar needs dbus-daemon");
  const { far, rest: args } = farIn(given.filter((flag) => flag !== "--bar"));
  const home = args[0] === "--home" ? args[1] : undefined;
  if (home === undefined && !["--server", "--drawn", "--try"].some((flag) => args.includes(flag)))
    throw new Error("name what to try it on: --try, --drawn, --server <url>, or --home <folder>");
  // What it is asked to do comes first.
  const asked = args.includes("--try")
    ? ["--try", ...args.filter((flag) => flag !== "--try")]
    : ["--run", ...args];
  const steps = (await Bun.stdin.text())
    .split("\n")
    .map((step) => step.trim())
    .filter((step) => step !== "" && !step.startsWith("#"));
  const isWithFar = far.length > 0;
  if (isWithFar && (!args.includes("--try") || args.includes("--drawn")))
    throw new Error("--far goes with --try, and not with --drawn");
  if (!isWithFar && steps.some(isOfFar)) throw new Error("away and back are for --try --far");
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => stopping.abort(new Error(`stopped by ${signal}`)));
  if (!isWithFar) return onDesktop({ asked, steps, home, hasBar });
  // Here and not by what opens the window, which does not say where the sandbox is.
  const others = args.filter((flag) => flag !== "--try");
  return withSandbox(
    (sandbox) =>
      onDesktop({
        asked: ["--run", ...others, ...triedOn(sandbox)],
        steps,
        home,
        hasBar,
        sandbox: sandbox.root,
      }),
    { agents: TO_TRY, far },
  );
};

/** Open the window on a desktop of its own, and do the steps there. */
const onDesktop = async ({
  asked,
  steps,
  home,
  hasBar,
  sandbox,
}: {
  /** What `build.ts` is told. */
  readonly asked: readonly string[];
  readonly steps: readonly string[];
  readonly home: string | undefined;
  readonly hasBar: boolean;
  /** The root of the sandbox, when it has a second server. */
  readonly sandbox?: string;
}): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "blood-window-"));
  const {
    WAYLAND_DISPLAY: _w,
    DISPLAY: _d,
    SWAYSOCK: _s,
    HYPRLAND_INSTANCE_SIGNATURE: _h,
    DBUS_SESSION_BUS_ADDRESS: _b,
    ...own
  } = process.env;
  const env: NodeJS.ProcessEnv = {
    ...own,
    XDG_RUNTIME_DIR: directory,
    WLR_BACKENDS: "headless",
    WLR_LIBINPUT_NO_DEVICES: "1",
  };
  let bus: ChildProcess | undefined;
  let desktop: ChildProcess | undefined;
  let bar: ChildProcess | undefined;
  let app: ChildProcess | undefined;
  let pointer: Pointer | undefined;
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
    const outside = { ...env, WAYLAND_DISPLAY: "wayland-1", SWAYSOCK: join(directory, socket ?? "") };
    const [program, words, inside] =
      home === undefined ? (["bun", [BUILD, ...asked], outside] as const) : installedIn(home, outside);
    // The icons are those that were installed in that home.
    const icons = home === undefined ? {} : { XDG_DATA_HOME: join(resolve(home), ".local/share") };
    if (hasBar) bar = spawn("quickshell", ["-p", BAR], { env: { ...outside, ...icons }, stdio: "ignore" });
    pointer = await Pointer.on(join(directory, "wayland-1"));
    app = spawn(program, words, { env: inside, stdio: ["ignore", "inherit", "inherit"] });
    const opening = app;
    const isShown = (): boolean => run("swaymsg", ["-t", "get_tree"], inside).includes('"name": "Corvi');
    await until(
      "the window",
      () => {
        if (opening.exitCode !== null || opening.signalCode !== null)
          throw new Error("the window ended before it was shown");
        return isShown();
      },
      120_000,
    );
    // What it shows first is read from the server.
    if (!steps[0]?.startsWith("now ")) await rest(2000);
    for (const step of steps) {
      const isAtOnce = step.startsWith("now ");
      const deed = isAtOnce ? step.slice(4) : step;
      await act(deed, pointer, inside, sandbox);
      // The window sends what was typed last before it goes.
      if (deed === "close") await until("the end of the window", () => !isShown(), 10_000);
      // Also at once it looks up for a moment, to hear a signal.
      await rest(isAtOnce ? 0 : 350);
    }
  } finally {
    pointer?.close();
    await ended(app);
    await ended(bar);
    await ended(desktop);
    await ended(bus);
    await rm(directory, { recursive: true, force: true });
  }
};

await main(process.argv.slice(2)).catch((thrown: unknown) => {
  // A signal to all of them can end sway first, and then a step fails on that.
  const failure: unknown = stopping.signal.aborted ? stopping.signal.reason : thrown;
  console.error(failure instanceof Error ? failure.message : failure);
  process.exitCode = 1;
});
