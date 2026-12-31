/**
 * The second sandbox of `bun run sandbox:server --far`: a Corvi as another computer has it, of this checkout or of an older
 * commit, paired with the first one.
 *
 * It is a sandbox like the first, started by the script of its own commit. All that the two share is what that script is asked
 * (`--root`, `--agents`, `--remote`, `--json`) and the line it answers. Those have to keep their names, and then nothing here
 * knows how an older Corvi is built or what isolates it.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

const CHECKOUT = join(import.meta.dir, "..");

/** The workspace of the first sandbox that is on the second. */
const FAR = "far";

/** A file that is there since all of Corvi is in Blood (#290). The setup of a commit before that downloads browsers and
 * Electron into the caches of whoever runs it. */
const SINCE = "apps/server/src/beside.ts";

export type FarVersion = {
  /** What it is called where one sees it. */
  readonly name: string;
  /** The commit to build it from; this checkout as it is when there is none. */
  readonly commit?: string;
};

/** Ask a server, and fail unless it does it. */
export type Ask = (path: string, method: string, body?: unknown) => Promise<unknown>;

const git = (...args: readonly string[]): string | undefined => {
  const { status, stdout } = spawnSync("git", [...args], { cwd: CHECKOUT, encoding: "utf8" });
  return status === 0 ? stdout.trim() : undefined;
};

/** Which Corvi `named` is, or why there can be none of it. */
export const farVersion = (named: string | undefined): FarVersion | { readonly error: string } => {
  if (named === undefined) return { name: "this checkout" };
  const commit = git("rev-parse", "--verify", "--quiet", "--end-of-options", `${named}^{commit}`);
  if (commit === undefined) return { error: `--far takes a commit of this repository, not ${named}` };
  if (git("cat-file", "-e", `${commit}:${SINCE}`) === undefined)
    return { error: `--far takes a commit from #290 on, when all of Corvi was in Blood: ${named} is older` };
  return { name: git("rev-parse", "--short", commit) ?? commit, commit };
};

/** Whether anything of the process group that `leader` started runs still. */
const isGroupThere = (leader: number): boolean => {
  try {
    process.kill(-leader, 0);
    return true;
  } catch {
    return false;
  }
};

const signalGroup = (leader: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(-leader, signal);
  } catch {
    // All of them have ended already.
  }
};

/** How long what was asked to stop has for it. */
const END_MS = 20_000;

/** End a program and all that it started. The program is asked first and alone, since it may have to clean up with the others. */
const endGroup = async (child: ChildProcess): Promise<void> => {
  const { pid } = child;
  if (pid === undefined) return;
  const until = async (isDone: () => boolean): Promise<void> => {
    const end = Date.now() + END_MS;
    while (!isDone() && Date.now() < end) await Bun.sleep(50);
  };
  const isEnded = (): boolean => child.exitCode !== null || child.signalCode !== null;
  if (!isEnded()) child.kill("SIGTERM");
  await until(isEnded);
  signalGroup(pid, "SIGTERM");
  await until(() => !isGroupThere(pid));
  signalGroup(pid, "SIGKILL");
};

/** What a sandbox says of itself once it is up. The last two are there only when it was asked for them. */
type Line = {
  readonly url: string;
  readonly root: string;
  readonly remote?: string;
  readonly code?: string;
};

export type FarSandbox = {
  /** Where its server listens, for this computer alone. It has another address each time that it comes back. */
  readonly url: () => string;
  readonly root: string;
  /** Build it, start it, and make it a workspace of the first one. */
  readonly open: () => Promise<void>;
  /** End its server and its terminals, as when that computer is turned off. */
  readonly leave: () => Promise<void>;
  /** Start it again with all that it had, where the first one looks for it. */
  readonly comeBack: () => Promise<void>;
  /** End it for good, also while it is being built. */
  readonly end: () => Promise<void>;
};

const AVAILABLE_MS = 30_000;

const untilAvailable = async (ask: Ask): Promise<void> => {
  const end = Date.now() + AVAILABLE_MS;
  for (;;) {
    const { availability } = (await ask("/api/remotes/availability", "GET")) as {
      readonly availability: readonly {
        readonly source: string;
        readonly status: { readonly _tag: string };
      }[];
    };
    const status = availability.find(({ source }) => source === FAR)?.status;
    if (status?._tag === "available") return;
    if (Date.now() > end)
      throw new Error(`the far server is not available to the first one: ${JSON.stringify(status)}`);
    await Bun.sleep(100);
  }
};

/** A second sandbox, in the folder of the first one. Nothing of it runs until it is opened. */
export const farSandbox = (options: {
  readonly version: FarVersion;
  /** The root of the first sandbox, whose owner removes it with all that is in it. */
  readonly within: string;
  readonly agents: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Asks the first server. */
  readonly ask: Ask;
  /** Asks the server at a URL. */
  readonly asking: (url: string) => Ask;
}): FarSandbox => {
  const { version, within, agents, env, ask, asking } = options;
  const root = join(within, "far");
  const log = join(within, "far.log");
  const checkout = version.commit === undefined ? CHECKOUT : join(within, "far-checkout");
  let child: ChildProcess | undefined;
  let line: Line | undefined;
  let isOver = false;

  const begin = (command: readonly string[], cwd: string, output: "pipe" | "log"): ChildProcess => {
    if (isOver) throw new Error("the far server was asked to end");
    const [program = "", ...args] = command;
    const said = openSync(log, "a");
    try {
      child = spawn(program, args, {
        cwd,
        env: { ...env },
        stdio: ["ignore", output === "pipe" ? "pipe" : said, said],
        // A group of its own, to end what a build started with it. A Ctrl+C is then for the first sandbox alone.
        detached: true,
      });
      const started = child;
      // Once all of its group have ended, their number can be another program's.
      started.once("exit", () => {
        if (child === started && started.pid !== undefined && !isGroupThere(started.pid)) child = undefined;
      });
      return started;
    } finally {
      closeSync(said);
    }
  };
  /** Fail with what was said last. */
  const fail = async (what: string): Promise<never> => {
    const said = (await readFile(log, "utf8").catch(() => "")).trimEnd().split("\n").slice(-20).join("\n");
    throw new Error(`the far server: ${what}\n${said}`);
  };
  const toEnd = async (command: readonly string[], cwd: string): Promise<void> => {
    const running = begin(command, cwd, "log");
    const code = await new Promise<number | string | null>((done, failed) => {
      running.once("error", failed);
      running.once("close", (status, signal) => done(status ?? signal));
    });
    if (code !== 0) await fail(`${command.join(" ")} ended with ${code}`);
  };

  const place = async (commit: string): Promise<void> => {
    await mkdir(checkout);
    const files = `${checkout}.tar`;
    await toEnd(["git", "archive", "--format=tar", "-o", files, commit], CHECKOUT);
    await toEnd(["tar", "-xf", files, "-C", checkout], within);
    await rm(files);
    await toEnd(["bun", "run", "setup"], checkout);
  };

  const start = async (more: readonly string[]): Promise<Line> => {
    const wanted = agents.length === 0 ? [] : ["--agents", agents.join(",")];
    const command = ["bun", "scripts/sandbox-server.ts", "--root", root, "--json", ...wanted, ...more];
    const running = begin(command, checkout, "pipe");
    const lines = createInterface({ input: running.stdout! });
    const first = await new Promise<string | undefined>((done) => {
      lines.once("line", done);
      lines.once("close", () => done(undefined));
      running.once("error", () => done(undefined));
    });
    if (first === undefined) return fail("it did not come up");
    line = JSON.parse(first) as Line;
    return line;
  };

  const leave = async (): Promise<void> => {
    if (child !== undefined) await endGroup(child);
    child = undefined;
  };
  const open = async (): Promise<void> => {
    if (version.commit !== undefined) await place(version.commit);
    const { url, remote, code } = await start(["--remote"]);
    if (remote === undefined || code === undefined) return fail("it gave no pairing code");

    // Its change has the id of the one here, so the title says which is which.
    const there = asking(url);
    await there("/api/changes/sandbox", "PATCH", { title: "A change on the far server" });
    await there("/api/projects", "POST", { title: "A far project" });

    const paired = (await ask("/api/workspaces/pair-remote", "POST", {
      url: remote,
      code,
      name: "sandbox",
    })) as {
      readonly token: string;
      readonly workspaces: readonly { readonly id: string }[];
    };
    const { workspaces } = (await ask("/api/workspaces", "GET")) as {
      readonly workspaces: readonly object[];
    };
    const { file } = (await ask("/api/settings", "GET")) as { readonly file: object };
    const workspace = {
      id: FAR,
      name: `Far (${version.name})`,
      remote: { url: remote, workspace: paired.workspaces[0]?.id, token: paired.token },
    };
    await ask("/api/settings", "PUT", { ...file, workspaces: [...workspaces, workspace] });
    await untilAvailable(ask);
  };

  return {
    root,
    url: () => {
      if (line === undefined) throw new Error("the far server is not up yet");
      return line.url;
    },
    open,
    leave,
    comeBack: async () => {
      if (child !== undefined && child.exitCode === null && child.signalCode === null) return;
      // One whose script was killed has a server that still runs.
      await leave();
      // Its settings have the address where it was. Asked for `--remote` again, an older one may take another.
      await start([]);
    },
    end: () => {
      isOver = true;
      return leave();
    },
  };
};
