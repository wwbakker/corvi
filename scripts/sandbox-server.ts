/**
 * A Corvi server that shares nothing with the one you use, for looking at a UI change:
 * `bun run sandbox:server`.
 *
 *   bun run sandbox:server                 # a fresh root, a seeded change, an OS-picked port
 *   bun run sandbox:server --port 4100     # a fixed port
 *   bun run sandbox:server --empty         # a brand-new install: no change, no repository
 *   bun run sandbox:server --root ~/sb     # a root you keep (never removed)
 *   bun run sandbox:server --keep          # keep the fresh root after Ctrl+C
 *   bun run sandbox:server --stop <root>   # stop the sandbox running on that root
 *
 * What it does: makes a root (a fresh `sandbox-XXXXXX` under the test temp base, or `--root`),
 * builds this checkout's page bundle into it (`CORVI_WEB_DIST`, so the shared `apps/web/dist` is
 * not touched), and starts `apps/server/src/server.ts` with every path it writes pointed into the
 * root — the same list the server tests use (`serverEnv`, `@corvi/test-support/server`). Unless
 * `--empty`, it seeds one change out of Ideation over a scratch repository, so the change pages of
 * `bun run shot` have something to show. Then it prints the URL and the command to capture it,
 * and stays in the foreground, passing the server's output through, until Ctrl+C: the server and
 * its terminal host are stopped and the fresh root is removed.
 *
 * A sandbox started in the background (an agent's) is stopped with `--stop <root>`: the sandbox
 * writes its own pid and start time to `<root>/sandbox.pid`, and `--stop` sends that process
 * SIGINT — the same Ctrl+C, so the same cleanup runs — after checking that the process with that
 * pid started at that time and is this script. Nothing is found by name or port, and a pid the
 * system handed to another process since is not the one recorded, so nothing else can be stopped
 * by it.
 *
 * The root is not named with the reserved `corvi-` prefix: `bun run test:clean` sweeps those as
 * test runs, and a sandbox someone is looking at is not a leftover.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { followServerUrl, serverEnv } from "@corvi/test-support/server";
import { pidAlive, testTempBase } from "@corvi/test-support/temp";
import { HostClient } from "@corvi/terminals/node/host-client";
import { cleanupOnce, installSignalCleanup } from "./run-lifecycle.ts";

const USAGE =
  "usage: bun run sandbox:server [--port <n>] [--root <dir>] [--empty] [--keep]\n" +
  "       bun run sandbox:server --stop <root>\n" +
  "  --port   default: one the OS picks\n" +
  "  --root   default: a fresh directory, removed on exit unless --keep\n" +
  "  --empty  no seeded change (a brand-new install)\n" +
  "  --stop   stop the sandbox running on <root> (the root it printed), as Ctrl+C would";

/** The change the seed creates: what `bun run shot`'s change pages show. */
const SEEDED = "sandbox";

type Args = {
  readonly port: string;
  readonly root?: string;
  readonly empty: boolean;
  readonly keep: boolean;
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
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === "--empty") empty = true;
    else if (argument === "--keep") keep = true;
    else if (argument === "--port" || argument === "--root") {
      const value = argv[++index];
      if (value === undefined || value.startsWith("--")) return { error: `${argument} needs a value` };
      if (argument === "--port") {
        if (!/^\d+$/.test(value) || Number(value) > 65_535)
          return { error: `--port takes a port, not ${value}` };
        port = value;
      } else root = resolve(value);
    } else return { error: `unknown argument ${argument}` };
  }
  return { port, empty, keep, ...(root === undefined ? {} : { root }) };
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
 * pid it names one process: a pid is handed out again, a pid at a start time is not. */
const startedAt = (pid: number): string | undefined => {
  const result = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const started = result.stdout.toString().trim();
  return result.exitCode === 0 && started !== "" ? started : undefined;
};

/** How long `--stop` waits for the sandbox to finish its cleanup before giving up on it. */
const STOP_WAIT_MS = 30_000;

/** Stop the sandbox running on `root`: SIGINT to the pid it recorded, once that process is seen to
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
  process.kill(pid, "SIGINT");
  const deadline = Date.now() + STOP_WAIT_MS;
  // Running as the sandbox still: a process that has exited and waits for its parent to collect it
  // keeps its pid, but not its command line.
  const running = (): boolean => pidAlive(pid) && isSandbox(commandOf(pid));
  while (running() && Date.now() < deadline) await Bun.sleep(200);
  if (running()) {
    console.error(`sandbox:server: pid ${pid} is still running ${STOP_WAIT_MS / 1000}s after SIGINT`);
    return 1;
  }
  console.log(`sandbox:server: stopped the sandbox on ${root}`);
  return 0;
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
  await run(["git", "commit", "-q", "-m", "init"], repo, identity);
  const response = await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({
      id: SEEDED,
      title: "A change to look at",
      branch: SEEDED,
      checkouts: [{ path: repo, location: "new", branch: { kind: "change" } }],
      workflow: "feature",
    }),
  });
  if (!response.ok) throw new Error(`seeding ${SEEDED} failed: ${response.status} ${await response.text()}`);
  // Created is not provisioned: a checkout that could not be made is reported in the answer.
  const answer = (await response.json()) as {
    provision?: { integration: string; ok: boolean; error?: string }[];
  };
  for (const step of answer.provision ?? []) {
    if (!step.ok)
      throw new Error(`provisioning ${SEEDED} failed in ${step.integration}: ${step.error ?? ""}`);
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
  const owned = args.root === undefined;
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
      console.log(`sandbox:server: kept ${root}`);
    }
  });
  let stopping = false;
  installSignalCleanup(cleanUp, () => {
    stopping = true;
  });

  try {
    await writeFile(pidFile(root), `${process.pid}\n${startedAt(process.pid) ?? ""}\n`);
    const dist = join(root, "web-dist");
    console.log(`sandbox:server: building the page bundle into ${dist}`);
    await run(["bun", "apps/web/src/node/build.ts", "--out", dist]);

    server = Bun.spawn(["node", "apps/server/src/server.ts"], {
      env: serverEnv(root, { CORVI_PORT: args.port, CORVI_WEB_DIST: dist }),
      stdout: "pipe",
      stderr: "inherit",
    });
    // The server's output is passed through for its whole life, and read for it: a pipe nobody
    // reads fills up, and a server writing to it then blocks.
    const url = await followServerUrl(
      { stdout: server.stdout as ReadableStream<Uint8Array>, exited: server.exited },
      { forward: (text) => void process.stdout.write(text) },
    );

    if (!args.empty) await seed(url, root);

    console.log(`
sandbox:server: ${url}
  root:    ${root}${owned && !args.keep ? " (removed on exit)" : ""}
  ${args.empty ? "no change seeded (--empty)" : `change: ${SEEDED} (feature workflow, out of Ideation)`}
  capture: CORVI_URL=${url} bun run shot [surface…] [--click <selector>]
  stop:    Ctrl+C, or from elsewhere: bun run sandbox:server --stop ${root}`);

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
