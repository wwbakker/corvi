/**
 * A Corvi server that shares nothing with the one you use, for looking at a change:
 * `bun run sandbox:server`.
 *
 *   bun run sandbox:server                 # a fresh root, a seeded change, an OS-picked port
 *   bun run sandbox:server --port 4100     # a fixed port
 *   bun run sandbox:server --empty         # a brand-new install: no change, no repository
 *   bun run sandbox:server --agents working,done,input   # a window per agent state
 *   bun run sandbox:server --root ~/sb     # a root you keep (never removed) and can start again
 *   bun run sandbox:server --seed docs     # the default workspace starts with docs/'s files
 *   bun run sandbox:server --keep          # keep the fresh root after Ctrl+C
 *   bun run sandbox:server --remote        # also for another device: a phone, or its emulator
 *   bun run sandbox:server --far           # and a second one, paired with it, as another computer has
 *   bun run sandbox:server --far 2b9f78dc  # the second one of an older commit
 *   bun run sandbox:server --json          # one line for a script: {"url":"…","root":"…"}
 *   bun run sandbox:server --stop <root>   # stop the sandbox running on that root
 *   bun run sandbox:server --away <root>   # turn the second one off, and on again with --back
 *
 * What it does: makes a root (a fresh `sandbox-XXXXXX` under the test temp base, or `--root`),
 * and starts this checkout's `corvi serve` with every path it writes pointed into the
 * root — the same list the server tests use (`serverEnv`, `@corvi/test-support/server`). Unless
 * `--empty`, it seeds one change over a scratch repository, so the pages of a
 * change have something to show; `--agents` also opens a window on that change per state
 * named and reports it as an agent's, so the tabs and the sidebar show agent states with no agent
 * running (the windows hold plain shells). A kept root that already has the change is not seeded
 * again: it comes up as it was left, with the agent logins made in it (docs/guides/testing.md,
 * "Live agent trials"). Then it prints the URL and how to open a window on it,
 * and stays in the foreground, passing the server's output through, until Ctrl+C: the server and
 * its terminal host are stopped and the fresh root is removed.
 *
 * A sandbox started in the background (an agent's) is stopped with `--stop <root>`: the sandbox
 * writes its own pid and start time to `<root>/sandbox.pid`, and `--stop` sends that process
 * SIGTERM, after checking that the process with that pid started at that time and is this script. The
 * same cleanup runs as on Ctrl+C, and the sandbox exits 0: it was asked to stop, and did. Nothing is found by name or port, and a pid the
 * system handed to another process since is not the one recorded, so nothing else can be stopped
 * by it. It ends with the terminal that it was started in, also under `nohup`; `setsid` keeps it.
 *
 * `--far` is for what a client does with a workspace of another computer (`far-sandbox.ts`). `--away` and `--back` write what they
 * want to `<root>/far.wanted`, with a name for the question, and the sandbox, which alone starts and ends the second one, answers in
 * `<root>/far.<name>`. The wish is there until it is done, and nobody else can ask meanwhile. `<root>/far.ready` is there from when
 * the sandbox listens.
 *
 * It cannot power this computer off: the program that would is a stand-in here, which refuses that and passes on the rest.
 *
 * An edit to the server needs a restart. SIGUSR2 to the sandbox's process starts its server again, on the same port and without
 * building it: the terminals go on. A window that is tried (`bun run app:try`) does that from its menu in the tray.
 *
 * `--json` is for scripts: stdout holds one line, the URL and the root, once the sandbox is up and
 * seeded, and everything else goes to stderr.
 *
 * The root is not named with the reserved `corvi-` prefix: `bun run test:clean` sweeps those as
 * test runs, and a sandbox someone is looking at is not a leftover. One that a test starts is, and has it.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { cp, link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { delimiter, join, resolve } from "node:path";
import { besideIn, buildCorvi, CORVI } from "@corvi/server/node/beside";
import { withoutPaneVariables } from "@corvi/test-support/isolation";
import { followServerUrl, serverEnv } from "@corvi/test-support/server";
import { pidAlive, testRun, testTempBase, testTempDir } from "@corvi/test-support/temp";
import { HostClient } from "@corvi/terminal-host/node/host-client";
import { type Ask, type FarSandbox, farSandbox, farVersion } from "./far-sandbox.ts";
import { cleanupOnce, installSignalCleanup } from "./run-lifecycle.ts";

const USAGE =
  "usage: bun run sandbox:server [--port <n>] [--root <dir>] [--empty | --agents <state,…>] [--seed <dir>] [--remote] [--far [<commit>]] [--keep] [--json]\n" +
  "       bun run sandbox:server --stop <root>\n" +
  "       bun run sandbox:server --away <root> | --back <root>\n" +
  "  --port   default: one the OS picks\n" +
  "  --root   a directory to keep and start again; default: a fresh one, removed on exit unless --keep\n" +
  "  --empty  no seeded change (a brand-new install)\n" +
  "  --agents a window on the seeded change per state: working, done, input (needs you)\n" +
  "  --seed   copy a folder's files into the default workspace before it starts (e.g. --seed docs);\n" +
  "           refused for a --root whose default workspace already has files\n" +
  "  --remote turn remote access on and print its address and a pairing code, for a phone or its emulator\n" +
  '  --json   print one line on stdout once it is up, {"url":"…","root":"…"}, with --remote also "remote" and "code"; the rest goes to stderr\n' +
  "  --far    start a second sandbox and pair it with this one, as its workspace `far`: of this checkout, or of an older\n" +
  "           commit (from #290 on), which is built first; not with --root\n" +
  "  --stop   stop the sandbox running on <root> (the root it printed), as Ctrl+C would; it exits 0\n" +
  "  --away   end the second server of the sandbox on <root>, and its terminals, as when that computer is turned off\n" +
  "  --back   start it again with all that it had; the first one finds it within half a minute";

/** The change the seed creates: what a window's pages of a change show. */
const SEEDED = "sandbox";

/** What an agent's reporter tells of it. */
type Report = {
  readonly status: "working" | "waiting";
  readonly reason?: "done" | "input";
  readonly sessionName: string;
  readonly message: string;
};

/** The parts of the settings that are used here. */
type Settings = {
  readonly file: { readonly remoteAccess?: { readonly port?: number } };
  readonly remoteAccessStatus: { readonly listening: boolean; readonly error?: string };
};

/** The agent states `--agents` can seed, each as its reporter would send it. */
const AGENT_REPORTS = {
  working: { status: "working", sessionName: "Add the login form", message: "Running the tests" },
  done: {
    status: "waiting",
    reason: "done",
    sessionName: "Fix the date parser",
    message: "The parser is fixed",
  },
  input: {
    status: "waiting",
    reason: "input",
    sessionName: "Update the dependencies",
    message: "May I run the installer?",
  },
} as const satisfies Record<string, Report>;

type AgentState = keyof typeof AGENT_REPORTS;

const isAgentState = (value: string): value is AgentState => Object.hasOwn(AGENT_REPORTS, value);

/** The server drops a `working` that is not repeated within a minute, as a reporter does. */
const REPEAT_MS = 20_000;

type Args = {
  readonly port: string;
  readonly root?: string;
  readonly empty: boolean;
  readonly keep: boolean;
  /** Print the URL and root as one JSON line on stdout, and everything else on stderr. */
  readonly json: boolean;
  /** Take requests of paired devices too, on a port of its own. */
  readonly remote: boolean;
  /** Start a second one, of a commit when one is named. */
  readonly far?: { readonly commit?: string };
  /** The agent windows to seed, in tab order; a state may be named more than once. */
  readonly agents: readonly AgentState[];
  /** A folder whose files go into the default workspace's configuration, which must have none yet:
   * a kept root's own files are never overwritten. */
  readonly seed?: string;
};

/** Where a sandbox records its own pid, for `--stop`. */
const pidFile = (root: string): string => join(root, "sandbox.pid");

/** What is asked of a sandbox that runs already. */
type Asked = "stop" | FarState;
type FarState = "away" | "back";

const parseArgs = (
  argv: readonly string[],
): Args | { readonly asked: Asked; readonly of: string } | { readonly error: string } => {
  const asked = (["stop", "away", "back"] as const).find((one) => argv[0] === `--${one}`);
  if (asked !== undefined) {
    const root = argv[1];
    if (root === undefined || root.startsWith("--")) return { error: `--${asked} needs the sandbox's root` };
    if (argv.length > 2) return { error: `--${asked} takes the root and nothing else` };
    return { asked, of: resolve(root) };
  }
  let port = "0";
  let root: string | undefined;
  let empty = false;
  let keep = false;
  let json = false;
  let remote = false;
  let agents: readonly AgentState[] = [];
  let seedFrom: string | undefined;
  let far: Args["far"];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === "--empty") empty = true;
    else if (argument === "--keep") keep = true;
    else if (argument === "--json") json = true;
    else if (argument === "--remote") remote = true;
    else if (argument === "--far") {
      const commit = argv[index + 1];
      if (commit === undefined || commit.startsWith("--")) far = {};
      else {
        far = { commit };
        index++;
      }
    } else if (
      argument === "--port" ||
      argument === "--root" ||
      argument === "--agents" ||
      argument === "--seed"
    ) {
      const value = argv[++index];
      if (value === undefined || value.startsWith("--")) return { error: `${argument} needs a value` };
      if (argument === "--port") {
        if (!/^\d+$/.test(value) || Number(value) > 65_535)
          return { error: `--port takes a port, not ${value}` };
        port = value;
      } else if (argument === "--agents") {
        const states = value.split(",");
        const unknown = states.find((state) => !isAgentState(state));
        if (unknown !== undefined)
          return {
            error: `--agents takes ${Object.keys(AGENT_REPORTS).join(", ")}, separated by commas, not "${unknown}"`,
          };
        agents = states.filter(isAgentState);
      } else if (argument === "--seed") {
        if (!existsSync(resolve(value)) || !statSync(resolve(value)).isDirectory())
          return { error: `--seed takes a folder that is there, not ${value}` };
        seedFrom = resolve(value);
      } else root = resolve(value);
    } else return { error: `unknown argument ${argument}` };
  }
  if (empty && agents.length > 0)
    return { error: "--agents needs the seeded change, which --empty leaves out" };
  // Its second server would be an older Corvi on the files of a newer one, after a start with another commit.
  if (far !== undefined && root !== undefined) return { error: "--far needs a fresh root, not --root" };
  return {
    port,
    empty,
    keep,
    json,
    remote,
    agents,
    ...(root === undefined ? {} : { root }),
    ...(seedFrom === undefined ? {} : { seed: seedFrom }),
    ...(far === undefined ? {} : { far }),
  };
};

/** Run a command to completion, failing with its stderr. */
const run = async (
  cmd: readonly string[],
  cwd?: string,
  env?: Record<string, string | undefined>,
): Promise<void> => {
  const process_ = Bun.spawn([...cmd], {
    ...(cwd === undefined ? {} : { cwd }),
    ...(env === undefined ? {} : { env }),
    stdout: "ignore",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([process_.exited, new Response(process_.stderr).text()]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} failed (${code}): ${stderr.trim()}`);
};

/** A folder to put first on a sandbox's PATH, with the program that powers a computer off: it refuses that one thing, and
 * does all else. Whoever clicks through a sandbox may press that button too. */
const withoutPowerOff = async (root: string): Promise<string> => {
  const folder = join(root, "no-power");
  await mkdir(folder, { recursive: true });
  if (process.platform === "win32") {
    const real = Bun.which("shutdown");
    await writeFile(
      join(folder, "shutdown.cmd"),
      `@echo off\r
echo %* | findstr /I /C:"/s" >nul && (echo a sandbox does not power this computer off 1>&2 & exit /b 1)\r
${real === null ? `echo shutdown is not here 1>&2\r\nexit /b 127` : `"${real}" %*`}\r
`,
    );
    await writeFile(
      join(folder, "shutdown"),
      `#!/bin/sh\ncase "$*" in *"/s"*) echo "a sandbox does not power this computer off" >&2; exit 1 ;; esac\n${real === null ? `echo "shutdown is not here" >&2; exit 127` : `exec '${real}' "$@"`}\n`,
      { mode: 0o755 },
    );
    return folder;
  }
  const [program, words] =
    process.platform === "darwin" ? ["osascript", "to shut down"] : ["systemctl", "poweroff"];
  const real = Bun.which(program);
  await writeFile(
    join(folder, program),
    `#!/bin/sh
case "$*" in *"${words}"*) echo "a sandbox does not power this computer off" >&2; exit 1 ;; esac
${real === null ? `echo "${program} is not here" >&2; exit 127` : `exec '${real}' "$@"`}
`,
    { mode: 0o755 },
  );
  return folder;
};

/** The command line of a running process, or undefined when it cannot be read. */
const commandOf = (pid: number): string | undefined => {
  const command =
    process.platform === "win32"
      ? [
          "powershell.exe",
          "-NoProfile",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
        ]
      : ["ps", "-ww", "-o", "command=", "-p", String(pid)];
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "ignore" });
  const said = result.stdout.toString().trim();
  return result.exitCode === 0 && said !== "" ? said : undefined;
};

const isSandbox = (command: string | undefined): boolean =>
  command !== undefined && command.includes("sandbox-server.ts");

/** When a running process started, as `ps` words it, or undefined when it cannot be read. With the
 * pid it names one process: a pid is handed out again, a pid at a start time is not. `ps` words the
 * time in the caller's locale and time zone; both are fixed here, so that the shell that stops a
 * sandbox reads the same time as the one that started it. */
const startedAt = (pid: number): string | undefined => {
  const result =
    process.platform === "win32"
      ? Bun.spawnSync(
          [
            "powershell.exe",
            "-NoProfile",
            "-Command",
            `$p = Get-Process -Id ${pid} -ErrorAction Stop; $p.StartTime.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")`,
          ],
          { stdout: "pipe", stderr: "ignore" },
        )
      : Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], {
          env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
          stdout: "pipe",
          stderr: "ignore",
        });
  const started = result.stdout.toString().trim();
  return result.exitCode === 0 && started !== "" ? started : undefined;
};

/** How long `--stop` waits for the sandbox to finish its cleanup before giving up on it. */
const STOP_WAIT_MS = 30_000;

/** The pid of the sandbox running on `root`, once that process is seen to be the one that wrote the record — started when
 * the record says, and this script. When its file is missing, stale (the process is gone) or foreign (the pid now belongs
 * to something else, another sandbox included), that is reported, and this answers the exit code. */
const runningOn = async (root: string): Promise<{ readonly pid: number } | { readonly code: number }> => {
  const file = pidFile(root);
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) {
    console.error(`sandbox:server: no sandbox is recorded on ${root} (no ${file})`);
    return { code: 1 };
  }
  const [pidLine = "", recorded = ""] = text.split("\n").map((line) => line.trim());
  const pid = Number(pidLine);
  if (!Number.isInteger(pid) || pid <= 0 || recorded === "") {
    console.error(`sandbox:server: ${file} does not record a sandbox; nothing was stopped`);
    return { code: 1 };
  }
  if (!pidAlive(pid)) {
    console.log(`sandbox:server: the sandbox on ${root} is already gone (pid ${pid})`);
    return { code: 0 };
  }
  const command = commandOf(pid);
  if (startedAt(pid) !== recorded || !isSandbox(command)) {
    console.error(
      `sandbox:server: pid ${pid} is not a sandbox any more (${command ?? "unreadable"}); nothing was stopped`,
    );
    return { code: 1 };
  }
  return { pid };
};

/** Whether it runs as the sandbox still: a process that has exited and waits for its parent to collect it
 * keeps its pid, but not its command line. */
const isRunning = (pid: number): boolean => pidAlive(pid) && isSandbox(commandOf(pid));

/** Stop the sandbox running on `root` with SIGTERM. Nothing else is signalled. Resolves the exit code. */
const stop = async (root: string): Promise<number> => {
  const found = await runningOn(root);
  if ("code" in found) return found.code;
  const { pid } = found;
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + STOP_WAIT_MS;
  while (isRunning(pid) && Date.now() < deadline) await Bun.sleep(200);
  if (isRunning(pid)) {
    console.error(`sandbox:server: pid ${pid} is still running ${STOP_WAIT_MS / 1000}s after SIGTERM`);
    return 1;
  }
  console.log(`sandbox:server: stopped the sandbox on ${root}`);
  return 0;
};

const wantedFile = (root: string): string => join(root, "far.wanted");
const readyFile = (root: string): string => join(root, "far.ready");
/** One for each question, so that nobody takes the answer to another's. */
const answerFile = (root: string, question: string): string => join(root, `far.${question}`);

/** How long the second server has to come back. One of this checkout is built again when that was edited. */
const BACK_MS = 90_000;

/** Have the sandbox running on `root` turn its second server off or on, and wait until it did. Resolves the exit code. */
const turnFar = async (root: string, wanted: FarState): Promise<number> => {
  const found = await runningOn(root);
  if ("code" in found) return found.code === 0 ? 1 : found.code;
  if (!existsSync(readyFile(root))) {
    console.error(`sandbox:server: the sandbox on ${root} has no second server, or that is still starting`);
    return 1;
  }
  const question = randomUUID();
  // Written whole before it is the wish, and one alone can be: who is killed on the way here leaves nothing in the way.
  const wish = join(root, `far.wish-${question}`);
  await writeFile(wish, `${wanted} ${question}`);
  const isTaken = await link(wish, wantedFile(root)).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return false;
      throw error;
    },
  );
  await rm(wish, { force: true });
  if (!isTaken) {
    console.error(`sandbox:server: the second server of ${root} is being turned off or on already`);
    return 1;
  }
  const deadline = Date.now() + BACK_MS;
  while (Date.now() < deadline && isRunning(found.pid)) {
    const answer = await readFile(answerFile(root, question), "utf8").catch(() => "");
    if (answer !== "") await rm(answerFile(root, question), { force: true });
    if (answer === wanted) {
      console.log(`sandbox:server: the second server is ${wanted}`);
      return 0;
    }
    if (answer !== "") {
      console.error(`sandbox:server: ${answer}`);
      return 1;
    }
    await Bun.sleep(50);
  }
  console.error(`sandbox:server: the sandbox on ${root} did not answer`);
  return 1;
};

/** Do what `turnFar` asks, for as long as the sandbox runs. */
const followWishes = async (root: string, far: FarSandbox, isEnding: () => boolean): Promise<void> => {
  await writeFile(readyFile(root), "");
  while (!isEnding()) {
    const [wanted, question] = (await readFile(wantedFile(root), "utf8").catch(() => "")).split(" ");
    if ((wanted === "away" || wanted === "back") && question !== undefined) {
      // For who reads the log of a test that waited too long: it says how far this came.
      console.error(`sandbox:server: turning the second server ${wanted === "away" ? "off" : "on"}`);
      const answer = await (wanted === "away" ? far.leave() : far.comeBack()).then(
        () => wanted,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      console.error(`sandbox:server: the second server: ${answer}`);
      // One that ends meanwhile removes the root.
      if (!isEnding()) {
        // First, since who gets the answer may ask again at once.
        await rm(wantedFile(root), { force: true });
        await writeFile(answerFile(root, question), answer);
      }
    }
    await Bun.sleep(100);
  }
};

/** Whether the root already has the seeded change: one kept from an earlier sandbox does. */
const isSeeded = async (url: string): Promise<boolean> => {
  const response = await fetch(`${url}/api/changes/${SEEDED}`);
  if (response.ok) return true;
  if (response.status === 404) return false;
  throw new Error(`looking for ${SEEDED} failed: ${response.status} ${await response.text()}`);
};

const isFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer().once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

/** A port for a root to keep. It is under those that Linux (from 32768) and macOS (from 49152) give to whoever
 * asks for any: one of them could be another program's by the next start, and a paired device looks for it there. */
const portToKeep = async (): Promise<number> => {
  for (let tries = 0; tries < 100; tries++) {
    const port = 20_000 + Math.floor(Math.random() * 12_768);
    if (await isFree(port)) return port;
  }
  throw new Error("--remote failed: no free port found between 20000 and 32767");
};

/** Asks the server at `url`, for the option `flag`. */
const asking =
  (flag: string, url: string): Ask =>
  async (path, method, body) => {
    const response = await fetch(`${url}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${flag} failed: ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  };

/** Turn remote access on, and make a pairing code. The settings are written as a whole, so what a kept
 * root has stays in them. */
const openRemote = async (url: string): Promise<{ readonly port: number; readonly code: string }> => {
  const ask = asking("--remote", url);
  const { file } = (await ask("/api/settings", "GET")) as Settings;
  // A device that was paired with a kept root knows its address.
  const port = file.remoteAccess?.port ?? (await portToKeep());
  const { remoteAccessStatus } = (await ask("/api/settings", "PUT", {
    ...file,
    remoteAccess: { enabled: true, port },
  })) as Settings;
  // The settings are saved also when it cannot listen, as when another program just took the port.
  if (!remoteAccessStatus.listening) throw new Error(`--remote failed: ${remoteAccessStatus.error}`);
  const { code } = (await ask("/api/devices/pairing-codes", "POST", {})) as { readonly code: string };
  return { port, code };
};

/** Create a change over the API, as the window does. Rejects also when the change is made but a part of it is not: a
 * checkout that failed is only reported in the answer. */
const createChange = async (url: string, body: object): Promise<void> => {
  const response = await fetch(`${url}/api/changes`, { method: "POST", body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`the change was refused: ${response.status} ${await response.text()}`);
  const { provision = [] } = (await response.json()) as {
    readonly provision?: readonly {
      readonly integration: string;
      readonly ok: boolean;
      readonly error?: string;
    }[];
  };
  const failed = provision.find((step) => !step.ok);
  if (failed !== undefined) throw new Error(`${failed.integration} failed: ${failed.error ?? ""}`);
};

/** One change over a scratch repository with one commit, created through the API
 * the way the app creates one. */
const seed = async (url: string, root: string): Promise<void> => {
  const repo = join(root, "repositories", "example");
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, "README.md"), "example\n\nA repository for the sandbox's change.\n");
  const identity = {
    ...process.env,
    GIT_AUTHOR_NAME: "Corvi sandbox",
    GIT_AUTHOR_EMAIL: "sandbox@corvi.test",
    GIT_COMMITTER_NAME: "Corvi sandbox",
    GIT_COMMITTER_EMAIL: "sandbox@corvi.test",
  };
  await run(["git", "init", "-q", "-b", "main"], repo, identity);
  await run(["git", "add", "."], repo, identity);
  // A kept root whose seeding failed after this has the commit already: nothing is left to add.
  await run(["git", "commit", "-q", "--allow-empty", "-m", "init"], repo, identity);
  await createChange(url, {
    id: SEEDED,
    title: "A change to look at",
    branch: SEEDED,
    checkouts: [{ path: repo, location: "new", branch: { kind: "change" } }],
    workflow: "feature",
  });
};

/** One window on the seeded change per state, reported through the routes an agent's window and its
 * reporter use. The incarnation a report must name is in the pane's environment for a real
 * reporter; here it is read from the sandbox's own terminal host. Answers what tells it all again. */
const seedAgents = async (
  url: string,
  socket: string,
  agents: readonly AgentState[],
): Promise<() => Promise<void>> => {
  const reports: object[] = [];
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const response = await fetch(`${url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(`seeding the agents failed: ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  };
  // A new window leads the row, so the last one named is opened first.
  for (const agent of agents.toReversed()) {
    const windows = (await post(`/api/changes/${SEEDED}/terminal/windows`, {
      action: "new",
      directory: "change",
    })) as readonly { readonly active: boolean; readonly activePane: string }[];
    // A new window is the active one.
    const sessionId = windows.find((window) => window.active)?.activePane;
    const client = await HostClient.connect(socket);
    const session = await client
      .list()
      .then((sessions) => sessions.find((entry) => entry.id === sessionId))
      .finally(() => client.close());
    if (session === undefined)
      throw new Error(`seeding the agents failed: no session for the ${agent} window`);
    const report = {
      sessionId: session.id,
      incarnation: session.incarnation,
      name: "claude",
      ...AGENT_REPORTS[agent],
    };
    await post("/api/terminals/status", report);
    if (AGENT_REPORTS[agent].status === "working") reports.push(report);
  }
  return async () => {
    // One whose window was closed is refused, which is no matter to the others.
    await Promise.allSettled(reports.map((report) => post("/api/terminals/status", report)));
  };
};

const main = async (): Promise<void> => {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(`sandbox:server: ${args.error}\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if ("asked" in args) {
    process.exitCode = await (args.asked === "stop" ? stop(args.of) : turnFar(args.of, args.asked));
    return;
  }
  const version = args.far === undefined ? undefined : farVersion(args.far.commit);
  if (version !== undefined && "error" in version) {
    console.error(`sandbox:server: ${version.error}\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  /** Say something to a person: not on stdout when that is a script's. */
  const say = args.json ? console.error : console.log;
  const owned = args.root === undefined;
  // A kept root's workspace is the user's: seeding it would overwrite what they changed there.
  const seeded = args.root === undefined ? undefined : join(args.root, "workspaces", "default");
  if (
    args.seed !== undefined &&
    seeded !== undefined &&
    existsSync(seeded) &&
    readdirSync(seeded).length > 0
  ) {
    console.error(
      `sandbox:server: --seed would overwrite ${seeded}, which already has files: drop --seed to start it as it was left, or use a fresh --root\n${USAGE}`,
    );
    process.exitCode = 2;
    return;
  }
  // That of a test names its run, for `clean-test.ts` to find what was left of it.
  const isOfTest = (process.env.CORVI_TEST_RUN ?? "") !== "";
  const fresh = (): Promise<string> =>
    isOfTest ? testTempDir("sandbox") : mkdtemp(join(testTempBase(), "sandbox-"));
  const root = args.root ?? (await fresh());
  await mkdir(root, { recursive: true });
  const socket = join(root, "state", "corvi", "host.sock");

  let server: ReturnType<typeof Bun.spawn> | undefined;
  let far: FarSandbox | undefined;
  const cleanUp = cleanupOnce(async (): Promise<void> => {
    await far?.end();
    if (server !== undefined) {
      server.kill();
      await server.exited.catch(() => undefined);
    }
    // The terminal host outlives its server by design; a sandbox's is its own (under the root).
    if (existsSync(socket) || existsSync(`${socket}.port`)) {
      const client = await HostClient.connect(socket).catch(() => undefined);
      await client?.shutdown().catch(() => undefined);
      client?.close();
    }
    if (owned && !args.keep) await rm(root, { recursive: true, force: true });
    else {
      // A kept root holds no sandbox any more: the next one on it writes its own.
      await rm(pidFile(root), { force: true });
      await rm(readyFile(root), { force: true });
      await rm(wantedFile(root), { force: true });
      say(`sandbox:server: kept ${root}`);
    }
  });
  let stopping = false;
  installSignalCleanup(
    cleanUp,
    () => {
      stopping = true;
    },
    // What `--stop` sends: a sandbox that was asked to stop, and did, has not failed.
    { SIGTERM: 0 },
  );

  try {
    await writeFile(pidFile(root), `${process.pid}\n${startedAt(process.pid) ?? ""}\n`);
    // Said first, so that it can be stopped while it is built.
    say(`sandbox:server: building corvi, for a sandbox on ${root}`);
    await buildCorvi();
    if (args.seed !== undefined) {
      // The default workspace's folder, as `serverEnv` places the configuration under the root.
      const workspace = join(root, "workspaces", "default");
      // Never over a file: the check before starting refused a workspace that had any.
      await cp(args.seed, workspace, { recursive: true, force: false });
      say(`sandbox:server: seeded ${workspace} from ${args.seed}`);
    }

    const path = [await withoutPowerOff(root), process.env.PATH ?? ""].join(delimiter);
    const env = serverEnv(root, {
      CORVI_PORT: args.port,
      PATH: path,
      ...(await besideIn(join(root, "beside"))),
    });
    const serve = (port: string): Promise<string> => {
      const started = Bun.spawn([CORVI, "serve"], {
        ...(isOfTest ? { argv0: `${CORVI} --corvi-test-run=${testRun()}` } : {}),
        env: { ...env, CORVI_PORT: port },
        stdout: "pipe",
        stderr: "inherit",
      });
      server = started;
      // The server's output is passed through for its whole life, and read for it: a pipe nobody
      // reads fills up, and a server writing to it then blocks.
      return followServerUrl(
        { stdout: started.stdout, exited: started.exited },
        { forward: (text) => void (args.json ? process.stderr : process.stdout).write(text) },
      );
    };
    const url = await serve(args.port);

    const kept = await isSeeded(url);
    if (!args.empty && !kept) await seed(url, root);
    const change = kept
      ? `change: ${SEEDED} (kept from an earlier run)`
      : args.empty
        ? "no change seeded (--empty)"
        : `change: ${SEEDED} (feature workflow)`;
    const repeat = await seedAgents(url, socket, args.agents);
    setInterval(() => void repeat(), REPEAT_MS).unref();
    const remote = args.remote ? await openRemote(url) : undefined;
    if (version !== undefined) {
      say(`sandbox:server: starting the second server, of ${version.name}`);
      far = farSandbox({
        version,
        within: root,
        agents: args.agents,
        // An older sandbox does not keep this computer from being powered off by itself.
        env: { ...withoutPaneVariables(process.env), PATH: path },
        ask: asking("--far", url),
        asking: (its) => asking("--far", its),
      });
      await far.open();
      void followWishes(root, far, () => stopping).catch((error: unknown) => {
        console.error(`sandbox:server: --away and --back do not work: ${String(error)}`);
      });
    }

    // Before anybody is told that it is up: until then the signal would end this process.
    let isAgain = false;
    process.on("SIGUSR2", () => {
      isAgain = true;
      server?.kill();
    });
    say(`
sandbox:server: ${url}
  root:    ${root}${owned && !args.keep ? " (removed on exit)" : ""}
  ${change}${args.agents.length === 0 ? "" : `\n  agents:  ${args.agents.join(", ")} (shells reported as agents)`}${
    remote === undefined
      ? ""
      : `\n  remote:  http://127.0.0.1:${remote.port}, from an Android emulator http://10.0.2.2:${remote.port}\n  pairing: ${remote.code} (soon out of date; another: curl -X POST ${url}/api/devices/pairing-codes -H 'content-type: application/json' -d '{}')`
  }
${
  far === undefined || version === undefined
    ? ""
    : `  far:     ${far.url()}, of ${version.name}, on ${far.root}\n           off and on again: bun run sandbox:server --away ${root}, and --back\n`
}  window:  bun apps/window/src/build.ts --run --server ${url}
  stop:    Ctrl+C, or from elsewhere: bun run sandbox:server --stop ${root}`);
    if (args.json)
      console.log(
        JSON.stringify({
          url,
          root,
          ...(remote === undefined ? {} : { remote: `http://127.0.0.1:${remote.port}`, code: remote.code }),
          ...(far === undefined ? {} : { far: { url: far.url(), root: far.root } }),
        }),
      );

    let code = await server!.exited;
    while (isAgain && !stopping) {
      isAgain = false;
      await serve(new URL(url).port).catch((error: unknown) => {
        // Asked to stop or to start again meanwhile, it does not come up.
        if (!stopping && !isAgain) throw error;
      });
      code = await server!.exited;
    }
    server = undefined;
    if (stopping) return;
    console.error(`sandbox:server: the server exited (${code})`);
    process.exitCode = code === 0 ? 0 : 1;
  } finally {
    stopping = true;
    await cleanUp();
  }
};

await main().catch((error: unknown) => {
  console.error(`sandbox:server: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
