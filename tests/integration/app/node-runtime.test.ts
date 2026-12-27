import { test, expect, beforeAll, afterAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readlinkSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { electronBinaryVersion, electronPackageVersion, installedElectron } from "@corvi/desktop/binary";
import { ensureHost, type HostClient } from "@corvi/terminal-host/node/host-client";
import { hostBuildId } from "@corvi/terminal-host/node/host-identity";
import { waitFor } from "@corvi/test-support/wait";
import { checkoutsOf, commitIn, gitRepo, runSh, testRun, testTempDir, waitForUrl } from "../helpers.ts";

/**
 * The server, on the runtime the app uses.
 *
 * The suite runs the server on Node, but the app runs it under Electron's own Node
 * (docs/manual/install.md). This is the one test that proves the app's binary can do it
 * for real: the same `apps/server/src/server.ts`, booted with
 * `ELECTRON_RUN_AS_NODE=1` (Node's type stripping runs the TypeScript), serving its page — which
 * means esbuild built it inside that process — and answering an API call.
 *
 * The port is the operating system's (`CORVI_PORT=0`) and readiness is the server's own line
 * (`corvi on <url>`) rather than a guess: a random port picked here once landed on a busy one, and
 * then the test said only "connection refused".
 *
 * It also proves the terminal under that runtime: the server starts its terminal host the way the
 * app's does (`process.execPath`, `ELECTRON_RUN_AS_NODE=1`), and a shell in it spawns, prints,
 * takes a resize it can read back with `stty size`, exits with its own code, and the host shuts
 * down. node-pty is a native module pinned for its prebuilds, and a successful install says nothing
 * about whether Electron's Node can drive it; the same check runs on a host under Node beside it.
 *
 * And it proves what Electron changes in `node:fs`: an `.asar` archive must be a file to the server,
 * not the folder Electron makes of it.
 *
 * The binary is found the way the app finds it (apps/desktop/src/electron/binary.ts), not at a
 * hardcoded `dist/electron`: that path is Linux's alone. The binary is required, not optional:
 * this is the only test that runs the server on the runtime the app uses, so a missing binary —
 * or one left behind by the previous `electron` version after an upgrade — fails here with the
 * command that fixes it instead of skipping and hiding the gap.
 */
const runtime: { readonly electron: string } | { readonly problem: string } = (() => {
  const electron = installedElectron();
  if (electron === undefined) {
    return { problem: "the electron package is not installed — run `bun install`" };
  }
  if (!existsSync(electron.binary)) {
    return {
      problem: `the Electron binary is missing at ${electron.binary} — run \`bun run electron:install\``,
    };
  }
  const binary = electronBinaryVersion(electron);
  const expected = electronPackageVersion(electron);
  if (binary !== expected) {
    return {
      problem:
        `the Electron binary is ${binary ?? "of unknown version"} but the electron package is ` +
        `${expected ?? "of unknown version"} — run \`bun run electron:install\``,
    };
  }
  return { electron: electron.binary };
})();

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn> | undefined;
/** Terminal hosts this file started. A host outlives its server by design, so each is shut down
 * here, and killed by its recorded pid if it does not go. */
const hosts = new Set<number>();

beforeAll(async () => {
  if ("problem" in runtime) throw new Error(runtime.problem);
  tmp = await testTempDir("node-runtime");
  const env = {
    ...process.env,
    CORVI_ROOT: join(tmp, "changes"),
    CORVI_CONFIG: join(tmp, "config.json"),
    CORVI_CACHE: join(tmp, "state.json"),
    // The built page and chunks go here, not into the running app's state directory: a test run
    // beside the real app must not rebuild the files it is serving.
    XDG_STATE_HOME: join(tmp, "state"),
    // The OS picks; the readiness line reports what it picked.
    CORVI_PORT: "0",
    // The server's host runs on the server's runtime unless this names another; other suites set it
    // to `node` on the shared process.env, and then the pty test below would prove nothing.
    CORVI_HOST_RUNTIME: undefined,
    // The one variable that turns Electron's binary into the Node that runs the server, which
    // is what the app's window does (apps/desktop/src/electron/main.ts).
    ELECTRON_RUN_AS_NODE: "1",
  };
  server = Bun.spawn([runtime.electron, "apps/server/src/server.ts", `--corvi-test-run=${testRun()}`], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    // Shared with the other server-spawning tests (apps/server/test/helpers.ts). The trailing slash the
    // server reports is dropped there, so it is restored for the page assertions below.
    url = `${await waitForUrl(server)}/`;
  } catch (e) {
    const errors = await new Response(server.stderr as ReadableStream).text().catch(() => "");
    throw new Error(`${e instanceof Error ? e.message : String(e)}\n${errors}`, { cause: e });
  }
});

afterAll(async () => {
  // Awaited, so the dying server cannot write its state into the directory being removed.
  server?.kill();
  await server?.exited;
  for (const pid of hosts) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  if (tmp !== undefined) await rm(tmp, { recursive: true, force: true });
});

test("the server runs on Electron's Node, page and all", async () => {
  const page = await fetch(url).then((r) => r.text());
  expect(page).toContain("<!doctype html>");
  expect(page).toContain('id="root"');
  // The page's script is the esbuild bundle the server made on its first page request.
  expect(page).toContain('src="./app.js"');
  const script = await fetch(`${url}app.js`).then((r) => r.text());
  expect(script.length).toBeGreaterThan(10_000);

  const workspaces = (await fetch(`${url}api/workspaces`).then((r) => r.json())) as {
    workspaces: unknown[];
  };
  expect(workspaces.workspaces.length).toBeGreaterThan(0);
}, 30_000);

/** The smallest archive Electron takes for one: the header's sizes, then an index with no files. Any
 * other content under the name would prove nothing: Electron can delete what it cannot open. */
const emptyAsar = (): Buffer => {
  const index = Buffer.from(JSON.stringify({ files: {} }));
  const sizes = Buffer.alloc(16);
  sizes.writeUInt32LE(4, 0);
  sizes.writeUInt32LE(index.length + 8, 4);
  sizes.writeUInt32LE(index.length + 4, 8);
  sizes.writeUInt32LE(index.length, 12);
  return Buffer.concat([sizes, index]);
};

test("a clone with an .asar archive in its node_modules is removed whole", async () => {
  // An installed `electron` package has such an archive, so any project that uses it does.
  const repo = await gitRepo(tmp, "asar");
  await Bun.write(join(repo, ".gitignore"), "node_modules\n");
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "ignore node_modules");
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const response = await fetch(`${url}${path}`, { method: "POST", body: JSON.stringify(body) });
    const answer: unknown = await response.json();
    if (!response.ok) throw new Error(`${path} answered ${response.status}: ${JSON.stringify(answer)}`);
    return answer;
  };
  const { changeDir } = (await post("api/changes", {
    id: "PROJ-ASAR",
    checkouts: checkoutsOf([repo]).map((spec) => ({ ...spec, kind: "clone" })),
  })) as { changeDir: string };
  const clone = join(changeDir, "asar");
  // Without a repository of its own it would be a worktree, which git deletes and not the server.
  expect(existsSync(join(clone, ".git", "HEAD"))).toBe(true);
  const archive = join(clone, "node_modules", "electron", "dist", "resources", "default_app.asar");
  await Bun.write(archive, emptyAsar());

  const { provision } = (await post("api/changes/PROJ-ASAR/repos", { checkouts: [] })) as {
    provision: { ok: boolean; error?: string }[];
  };
  expect(provision.filter((entry) => !entry.ok)).toEqual([]);
  expect(existsSync(clone)).toBe(false);
}, 30_000);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The executable a process runs: `/proc` where there is one, and `ps` (the path it was started by)
 * elsewhere. `-ww` because `ps` may cut a line to a default width, and the binary's path is long. */
const executableOf = (pid: number): string =>
  existsSync(`/proc/${pid}/exe`)
    ? readlinkSync(`/proc/${pid}/exe`)
    : execFileSync("ps", ["-ww", "-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).trim();

/**
 * What the testing guide asks of node-pty before its pin moves, on one host: a shell spawns and its
 * output arrives; a resize from 80x24 to 100x30 reaches the pty, read back by `stty size` inside
 * it; the exit code is the shell's; and the host shuts down. The size is printed behind a marker so
 * the echoed command line cannot match.
 */
const ptyRoundTrip = async (client: HostClient, cwd: string): Promise<void> => {
  const id = "pty";
  let output = "";
  client.onData(id, (data) => {
    output += data.toString("utf8");
  });
  await client.open(id, {
    cwd,
    command: ["/bin/sh"],
    cols: 80,
    rows: 24,
    // The whole environment, so the host's own (ELECTRON_RUN_AS_NODE included) is not the shell's.
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd },
  });
  await client.attach(id);
  const size = `printf 'SIZE=%s.\\n' "$(stty size)"\n`;

  expect(await client.write(id, size)).toBe(true);
  await waitFor("the shell to report 24 rows by 80 columns", async () => output.includes("SIZE=24 80."));

  expect(await client.resize(id, 100, 30)).toBe(true);
  expect(await client.write(id, size)).toBe(true);
  await waitFor("the shell to report 30 rows by 100 columns", async () => output.includes("SIZE=30 100."));

  expect(await client.write(id, "exit 7\n")).toBe(true);
  await waitFor("the shell to exit", async () =>
    (await client.list()).some((session) => session.id === id && !session.alive),
  );
  const ended = (await client.list()).find((session) => session.id === id);
  expect(ended?.exitCode).toBe(7);

  const { pid } = await client.info();
  await client.shutdown();
  client.close();
  await waitFor("the host to shut down", async () => !alive(pid));
  // Gone, so the fallback in afterAll must not signal the pid: it may be another process's by then.
  hosts.delete(pid);
};

test("a terminal runs on Electron's Node: spawn, output, resize, exit, shutdown", async () => {
  if ("problem" in runtime) throw new Error(runtime.problem);
  // The server starts its own host, as the app's does when its first terminal opens.
  const restarted = (await fetch(`${url}api/terminals/host/restart`, { method: "POST" }).then((r) =>
    r.json(),
  )) as { running: boolean };
  expect(restarted.running).toBe(true);

  // The host is there, so this adopts it and starts nothing. Asked for with the server's own identity
  // (its checkout is this process's directory, and its build the host modules' hash), so an empty
  // `stale` says it is the server's host and not another one found at the socket.
  const { client, adopted, stale } = await ensureHost({
    socket: join(tmp, "state", "corvi", "host.sock"),
    checkout: process.cwd(),
    buildId: hostBuildId(),
  });
  expect(adopted).toBe(true);
  expect(stale).toEqual([]);
  const { pid } = await client.info();
  hosts.add(pid);
  expect(realpathSync(executableOf(pid))).toBe(realpathSync(runtime.electron));

  await ptyRoundTrip(client, tmp);
}, 60_000);

test("a terminal runs on Node: spawn, output, resize, exit, shutdown", async () => {
  const dir = await testTempDir("node-runtime-host");
  try {
    const { client } = await ensureHost({
      socket: join(dir, "host.sock"),
      checkout: dir,
      buildId: "node-runtime",
      runtime: "node",
    });
    hosts.add((await client.info()).pid);
    await ptyRoundTrip(client, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
