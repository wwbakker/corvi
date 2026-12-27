/**
 * A Corvi server that shares nothing with the one you use, for looking at a UI change:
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
 *   bun run sandbox:server --json          # one line for a script: {"url":"…","root":"…"}
 *   bun run sandbox:server --stop <root>   # stop the sandbox running on that root
 *
 * What it does: makes a root (a fresh `sandbox-XXXXXX` under the test temp base, or `--root`),
 * builds this checkout's page bundle into it (`CORVI_WEB_DIST`, so the shared `apps/web/dist` is
 * not touched), and starts `apps/server/src/server.ts` with every path it writes pointed into the
 * root — the same list the server tests use (`serverEnv`, `@corvi/test-support/server`). Unless
 * `--empty`, it seeds one change out of Ideation over a scratch repository, so the change pages of
 * `bun run shot` have something to show; `--agents` also opens a window on that change per state
 * named and reports it as an agent's, so the tabs and the sidebar show agent states with no agent
 * running (the windows hold plain shells). A kept root that already has the change is not seeded
 * again: it comes up as it was left, with the agent logins made in it (docs/guides/testing.md,
 * "Live agent trials"). Then it prints the URL and the command to capture it,
 * and stays in the foreground, passing the server's output through, until Ctrl+C: the server and
 * its terminal host are stopped and the fresh root is removed.
 *
 * A sandbox started in the background (an agent's) is stopped with `--stop <root>`: the sandbox
 * writes its own pid and start time to `<root>/sandbox.pid`, and `--stop` sends that process
 * SIGTERM, after checking that the process with that pid started at that time and is this script. The
 * same cleanup runs as on Ctrl+C, and the sandbox exits 0: it was asked to stop, and did. Nothing is found by name or port, and a pid the
 * system handed to another process since is not the one recorded, so nothing else can be stopped
 * by it.
 *
 * The server reads the page bundle from disk on each request, so a page edit shows up once the bundle
 * is built into the root again (the `rebuild:` command printed); an edit to the server needs a restart.
 *
 * `--json` is for scripts: stdout holds one line, the URL and the root, once the sandbox is up and
 * seeded, and everything else goes to stderr.
 *
 * The root is not named with the reserved `corvi-` prefix: `bun run test:clean` sweeps those as
 * test runs, and a sandbox someone is looking at is not a leftover.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { join, resolve } from "node:path";
import type { TerminalStatusDto, TerminalWindowDto } from "@corvi/contracts/api";
import type { PairingCodeResponseDto } from "@corvi/contracts/devices";
import type { SettingsView } from "@corvi/contracts/settings-view";
import { followServerUrl, serverEnv } from "@corvi/test-support/server";
import { pidAlive, testTempBase } from "@corvi/test-support/temp";
import { HostClient } from "@corvi/terminal-host/node/host-client";
import { createChange } from "./create-change.ts";
import { cleanupOnce, installSignalCleanup } from "./run-lifecycle.ts";

const USAGE =
  "usage: bun run sandbox:server [--port <n>] [--root <dir>] [--empty | --agents <state,…>] [--seed <dir>] [--remote] [--keep] [--json]\n" +
  "       bun run sandbox:server --stop <root>\n" +
  "  --port   default: one the OS picks\n" +
  "  --root   a directory to keep and start again; default: a fresh one, removed on exit unless --keep\n" +
  "  --empty  no seeded change (a brand-new install)\n" +
  "  --agents a window on the seeded change per state: working, done, input (needs you)\n" +
  "  --seed   copy a folder's files into the default workspace before it starts (e.g. --seed docs);\n" +
  "           refused for a --root whose default workspace already has files\n" +
  "  --remote turn remote access on and print its address and a pairing code, for a phone or its emulator\n" +
  '  --json   print one line on stdout once it is up, {"url":"…","root":"…"}, with --remote also "remote" and "code"; the rest goes to stderr\n' +
  "  --stop   stop the sandbox running on <root> (the root it printed), as Ctrl+C would; it exits 0";

/** The change the seed creates: what `bun run shot`'s change pages show. */
const SEEDED = "sandbox";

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
} as const satisfies Record<string, Omit<TerminalStatusDto, "sessionId" | "incarnation">>;

type AgentState = keyof typeof AGENT_REPORTS;

const isAgentState = (value: string): value is AgentState => Object.hasOwn(AGENT_REPORTS, value);

/** How long a seeded `working` holds. The server drops one that is not repeated within a minute,
 * and nothing repeats a seeded one: a day outlasts anyone looking at it. */
const SEEDED_STATUS_TTL_MS = 24 * 60 * 60 * 1000;

type Args = {
  readonly port: string;
  readonly root?: string;
  readonly empty: boolean;
  readonly keep: boolean;
  /** Print the URL and root as one JSON line on stdout, and everything else on stderr. */
  readonly json: boolean;
  /** Take requests of paired devices too, on a port of its own. */
  readonly remote: boolean;
  /** The agent windows to seed, in tab order; a state may be named more than once. */
  readonly agents: readonly AgentState[];
  /** A folder whose files go into the default workspace's configuration, which must have none yet:
   * a kept root's own files are never overwritten. */
  readonly seed?: string;
};

/** Where a sandbox records its own pid, for `--stop`. */
const pidFile = (root: string): string => join(root, "sandbox.pid");

const parseArgs = (
  argv: readonly string[],
): Args | { readonly stop: string } | { readonly error: string } => {
  if (argv[0] === "--stop") {
    const root = argv[1];
    if (root === undefined || root.startsWith("--")) return { error: "--stop needs the sandbox's root" };
    if (argv.length > 2) return { error: "--stop takes the root and nothing else" };
    return { stop: resolve(root) };
  }
  let port = "0";
  let root: string | undefined;
  let empty = false;
  let keep = false;
  let json = false;
  let remote = false;
  let agents: readonly AgentState[] = [];
  let seedFrom: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === "--empty") empty = true;
    else if (argument === "--keep") keep = true;
    else if (argument === "--json") json = true;
    else if (argument === "--remote") remote = true;
    else if (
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
  return {
    port,
    empty,
    keep,
    json,
    remote,
    agents,
    ...(root === undefined ? {} : { root }),
    ...(seedFrom === undefined ? {} : { seed: seedFrom }),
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

/** The command line of a running process, or undefined when it cannot be read. */
const commandOf = (pid: number): string | undefined => {
  const result = Bun.spawnSync(["ps", "-ww", "-o", "command=", "-p", String(pid)], {
    stdout: "pipe",
    stderr: "ignore",
  });
  return result.exitCode === 0 ? result.stdout.toString().trim() : undefined;
};

const isSandbox = (command: string | undefined): boolean =>
  command !== undefined && command.includes("sandbox-server.ts");

/** When a running process started, as `ps` words it, or undefined when it cannot be read. With the
 * pid it names one process: a pid is handed out again, a pid at a start time is not. `ps` words the
 * time in the caller's locale and time zone; both are fixed here, so that the shell that stops a
 * sandbox reads the same time as the one that started it. */
const startedAt = (pid: number): string | undefined => {
  const result = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    stdout: "pipe",
    stderr: "ignore",
  });
  const started = result.stdout.toString().trim();
  return result.exitCode === 0 && started !== "" ? started : undefined;
};

/** How long `--stop` waits for the sandbox to finish its cleanup before giving up on it. */
const STOP_WAIT_MS = 30_000;

/** Stop the sandbox running on `root`: SIGTERM to the pid it recorded, once that process is seen to
 * be the one that wrote the record — started when the record says, and this script. A pid file
 * that is missing, stale (the process is gone) or foreign (the pid now belongs to something else,
 * another sandbox included) is reported and nothing is signalled. Resolves the exit code. */
const stop = async (root: string): Promise<number> => {
  const file = pidFile(root);
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) {
    console.error(`sandbox:server: no sandbox is recorded on ${root} (no ${file})`);
    return 1;
  }
  const [pidLine = "", recorded = ""] = text.split("\n").map((line) => line.trim());
  const pid = Number(pidLine);
  if (!Number.isInteger(pid) || pid <= 0 || recorded === "") {
    console.error(`sandbox:server: ${file} does not record a sandbox; nothing was stopped`);
    return 1;
  }
  if (!pidAlive(pid)) {
    console.log(`sandbox:server: the sandbox on ${root} is already gone (pid ${pid})`);
    return 0;
  }
  const command = commandOf(pid);
  if (startedAt(pid) !== recorded || !isSandbox(command)) {
    console.error(
      `sandbox:server: pid ${pid} is not a sandbox any more (${command ?? "unreadable"}); nothing was stopped`,
    );
    return 1;
  }
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + STOP_WAIT_MS;
  // Running as the sandbox still: a process that has exited and waits for its parent to collect it
  // keeps its pid, but not its command line.
  const running = (): boolean => pidAlive(pid) && isSandbox(commandOf(pid));
  while (running() && Date.now() < deadline) await Bun.sleep(200);
  if (running()) {
    console.error(`sandbox:server: pid ${pid} is still running ${STOP_WAIT_MS / 1000}s after SIGTERM`);
    return 1;
  }
  console.log(`sandbox:server: stopped the sandbox on ${root}`);
  return 0;
};

/** Whether the root already has the seeded change: one kept from an earlier sandbox does. */
const isSeeded = async (url: string): Promise<boolean> => {
  const response = await fetch(`${url}/api/changes/${SEEDED}`);
  if (response.ok) return true;
  if (response.status === 404) return false;
  throw new Error(`looking for ${SEEDED} failed: ${response.status} ${await response.text()}`);
};

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** Turn remote access on, and make a pairing code. The settings are written as a whole, so what a kept
 * root has stays in them. */
const openRemote = async (url: string): Promise<{ readonly port: number; readonly code: string }> => {
  const ask = async (path: string, method: string, body?: unknown): Promise<unknown> => {
    const response = await fetch(`${url}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw new Error(`--remote failed: ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  };
  const { file } = (await ask("/api/settings", "GET")) as SettingsView;
  // A device that was paired with a kept root knows its address.
  const port = file.remoteAccess?.port ?? (await freePort());
  const { remoteAccessStatus } = (await ask("/api/settings", "PUT", {
    ...file,
    remoteAccess: { enabled: true, port },
  })) as SettingsView;
  // The settings are saved also when it cannot listen, as when another program just took the port.
  if (!remoteAccessStatus.listening) throw new Error(`--remote failed: ${remoteAccessStatus.error}`);
  const { code } = (await ask("/api/devices/pairing-codes", "POST", {})) as PairingCodeResponseDto;
  return { port, code };
};

/** One change out of Ideation over a scratch repository with one commit, created through the API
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
 * reporter; here it is read from the sandbox's own terminal host. */
const seedAgents = async (url: string, socket: string, agents: readonly AgentState[]): Promise<void> => {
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
    })) as TerminalWindowDto[];
    // A new window is the active one.
    const sessionId = windows.find((window) => window.active)?.activePane;
    const client = await HostClient.connect(socket);
    const session = await client
      .list()
      .then((sessions) => sessions.find((entry) => entry.id === sessionId))
      .finally(() => client.close());
    if (session === undefined)
      throw new Error(`seeding the agents failed: no session for the ${agent} window`);
    const report: TerminalStatusDto = {
      sessionId: session.id,
      incarnation: session.incarnation,
      name: "claude",
      ...AGENT_REPORTS[agent],
    };
    await post("/api/terminals/status", report);
  }
};

const main = async (): Promise<void> => {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(`sandbox:server: ${args.error}\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if ("stop" in args) {
    process.exitCode = await stop(args.stop);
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
  const root = args.root ?? (await mkdtemp(join(testTempBase(), "sandbox-")));
  await mkdir(root, { recursive: true });
  const socket = join(root, "state", "corvi", "host.sock");

  let server: ReturnType<typeof Bun.spawn> | undefined;
  const cleanUp = cleanupOnce(async (): Promise<void> => {
    if (server !== undefined) {
      server.kill();
      await server.exited.catch(() => undefined);
    }
    // The terminal host outlives its server by design; a sandbox's is its own (under the root).
    if (existsSync(socket)) {
      const client = await HostClient.connect(socket).catch(() => undefined);
      await client?.shutdown().catch(() => undefined);
      client?.close();
    }
    if (owned && !args.keep) await rm(root, { recursive: true, force: true });
    else {
      // A kept root holds no sandbox any more: the next one on it writes its own.
      await rm(pidFile(root), { force: true });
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
    const dist = join(root, "web-dist");
    say(`sandbox:server: building the page bundle into ${dist}`);
    await run(["bun", "apps/web/src/node/build.ts", "--out", dist]);
    await run(["bun", "run", "build:host"]);
    if (args.seed !== undefined) {
      // The default workspace's folder, as `serverEnv` places the configuration under the root.
      const workspace = join(root, "workspaces", "default");
      // Never over a file: the check before starting refused a workspace that had any.
      await cp(args.seed, workspace, { recursive: true, force: false });
      say(`sandbox:server: seeded ${workspace} from ${args.seed}`);
    }

    server = Bun.spawn(["node", "apps/server/src/server.ts"], {
      env: serverEnv(root, {
        CORVI_PORT: args.port,
        CORVI_WEB_DIST: dist,
        ...(args.agents.length === 0 ? {} : { CORVI_STATUS_TTL_MS: String(SEEDED_STATUS_TTL_MS) }),
      }),
      stdout: "pipe",
      stderr: "inherit",
    });
    // The server's output is passed through for its whole life, and read for it: a pipe nobody
    // reads fills up, and a server writing to it then blocks.
    const url = await followServerUrl(
      { stdout: server.stdout as ReadableStream<Uint8Array>, exited: server.exited },
      { forward: (text) => void (args.json ? process.stderr : process.stdout).write(text) },
    );

    const kept = await isSeeded(url);
    if (!args.empty && !kept) await seed(url, root);
    const change = kept
      ? `change: ${SEEDED} (kept from an earlier run)`
      : args.empty
        ? "no change seeded (--empty)"
        : `change: ${SEEDED} (feature workflow, out of Ideation)`;
    await seedAgents(url, socket, args.agents);
    const remote = args.remote ? await openRemote(url) : undefined;

    say(`
sandbox:server: ${url}
  root:    ${root}${owned && !args.keep ? " (removed on exit)" : ""}
  ${change}${args.agents.length === 0 ? "" : `\n  agents:  ${args.agents.join(", ")} (shells reported as agents)`}${
    remote === undefined
      ? ""
      : `\n  remote:  http://127.0.0.1:${remote.port}, from an Android emulator http://10.0.2.2:${remote.port}\n  pairing: ${remote.code} (soon out of date; another: curl -X POST ${url}/api/devices/pairing-codes -H 'content-type: application/json' -d '{}')`
  }
  capture: CORVI_URL=${url} bun run shot [surface…] [--click <selector>]
  rebuild: bun run build:web --out ${dist} (after a page edit; a server edit needs a restart)
  stop:    Ctrl+C, or from elsewhere: bun run sandbox:server --stop ${root}`);
    if (args.json)
      console.log(
        JSON.stringify({
          url,
          root,
          ...(remote === undefined ? {} : { remote: `http://127.0.0.1:${remote.port}`, code: remote.code }),
        }),
      );

    const code = await server.exited;
    server = undefined;
    if (stopping) return;
    console.error(`sandbox:server: the server exited (${code})`);
    process.exitCode = code === 0 ? 0 : 1;
  } finally {
    await cleanUp();
  }
};

await main().catch((error: unknown) => {
  console.error(`sandbox:server: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
