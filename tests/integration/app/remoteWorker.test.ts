import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readlink, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { withHarnessStandIns } from "@corvi/test-support/server";
import type { MachinesResponseDto } from "@corvi/contracts/machines";
import { ensureHost, type HostClient } from "@corvi/workers/node/host-client";
import { hostBuildId } from "@corvi/workers/node/host-identity";
import {
  checkoutsOf,
  commitIn,
  runSh,
  startTestServer,
  stopTestServer,
  testTempDir,
  waitFor,
} from "../../../apps/server/test/helpers.ts";

/**
 * A worker on a machine of its own, as far as one machine can show it: a server, and the worker
 * (`@corvi/worker`) as a separate process with a state directory of its own, joined by a loopback
 * WebSocket. The server and the worker's host run on Node.
 */
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
const workers: { proc: ReturnType<typeof Bun.spawn>; state: string }[] = [];

const post = (path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const workerCommand = (state: string, ...args: string[]): string[] => [
  "node",
  "--experimental-strip-types",
  "apps/worker/src/main.ts",
  ...args,
  "--state",
  state,
];

type Paired = { readonly name: string; readonly state: string; readonly id: string };

/** Pair a worker with a fresh code. */
const pair = async (name: string): Promise<Paired> => {
  const state = join(tmp, `worker-${name}`);
  const { code } = (await (await post("/api/devices/pairing-codes", { role: "worker" })).json()) as {
    code: string;
  };
  const paired = Bun.spawnSync(workerCommand(state, "pair", url, code, "--name", name));
  expect(paired.stdout.toString()).toContain(`paired as "${name}"`);
  const { id } = (await Bun.file(join(state, "worker.json")).json()) as { id: string };
  // A machine that was just added is no workspace's to use.
  const opened = await fetch(`${url}/api/machines/${id}/workspaces`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workspaces: ["default"] }),
  });
  expect(opened.status).toBe(200);
  return { name, state, id };
};

/** Start a paired worker's process: the one that dials the server. Its host outlives it. */
const dial = (worker: Paired): ReturnType<typeof Bun.spawn> => dialWith(worker, {});

/** Keys in the worker machine's own environment, which are not its agents' to use. */
const THEIR_KEYS = { ANTHROPIC_API_KEY: "the-worker-s", MISTRAL_API_KEY: "the-worker-s" };
const KEYS = '"${ANTHROPIC_API_KEY-unset} ${MISTRAL_API_KEY-unset}"';

const dialWith = (worker: Paired, env: Readonly<Record<string, string>>): ReturnType<typeof Bun.spawn> => {
  const proc = Bun.spawn(workerCommand(worker.state, "start"), {
    // Its own programs first, as that machine would have them, and a shell with no start-up
    // files of whoever runs the suite.
    env: {
      ...process.env,
      PATH: `${join(worker.state, "bin")}:${process.env.PATH ?? ""}`,
      ZDOTDIR: join(worker.state, "zdotdir"),
      // Its pools are the machine's: each of these stands for one of its own.
      XDG_STATE_HOME: join(worker.state, "xdg-state"),
      ...env,
    },
    stdout: process.env.CORVI_TEST_LOUD ? "inherit" : "ignore",
    stderr: process.env.CORVI_TEST_LOUD ? "inherit" : "ignore",
  });
  workers.push({ proc, state: worker.state });
  return proc;
};

const connected = (name: string, is = true): Promise<void> =>
  waitFor(
    `the worker ${name} to be ${is ? "connected" : "gone"}`,
    async () => (await listed()).some((worker) => worker.name === name && worker.connected === is),
    30_000,
  );

/** The worker's own host, asked directly: what a session there is, and typing into it. */
const hostOf = async (worker: Paired): Promise<HostClient> =>
  (
    await ensureHost({
      socket: join(worker.state, "host.sock"),
      checkout: process.cwd(),
      buildId: hostBuildId(),
      runtime: "node",
    })
  ).client;

const listed = async (): Promise<MachinesResponseDto["machines"]> =>
  ((await (await fetch(`${url}/api/machines`)).json()) as MachinesResponseDto).machines;

beforeAll(async () => {
  // As it really is, which is how a worker names its own: the temp base is a link on macOS.
  tmp = await realpath(await testTempDir("remote-worker"));
  // A home of its own: some programs' state is found from it alone, and the user's is never carried.
  await mkdir(join(tmp, "home"));
  // And a directory of programs of its own, first on its PATH, for a test to put a stand-in in.
  const path = `${join(tmp, "server-bin")}:${withHarnessStandIns(tmp, process.env.PATH ?? "")}`;
  ({ server, url } = await startTestServer(tmp, {
    env: { HOME: join(tmp, "home"), PATH: path, ANTHROPIC_API_KEY: "", MISTRAL_API_KEY: "the-server-s" },
  }));
}, 60_000);

afterAll(async () => {
  for (const { proc, state } of workers) {
    proc.kill();
    await proc.exited.catch(() => undefined);
    // Its host outlives it by design: a test leaves no process behind.
    const socket = join(state, "host.sock");
    if (existsSync(socket)) {
      const host = await ensureHost({
        socket,
        checkout: process.cwd(),
        buildId: hostBuildId(),
        runtime: "node",
      }).catch(() => undefined);
      await host?.client.shutdown().catch(() => undefined);
      host?.client.close();
    }
  }
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

let mac: Paired;
let macProcess: ReturnType<typeof Bun.spawn>;

test("a paired worker connects and is listed with what it is and its one pool", async () => {
  mac = await pair("mac");
  macProcess = dial(mac);
  await connected("mac");
  const [local, remote] = await listed();
  expect(local).toMatchObject({ id: "local", local: true });
  expect(remote).toMatchObject({ id: mac.id, name: "mac", local: false, connected: true, sessions: 0 });
  expect(remote?.pools).toMatchObject([{ name: "mac", reference: `${mac.id}/mac`, workspaces: ["default"] }]);
  expect(remote?.backends).toContain("host");
  expect(remote?.differences).toEqual([]);
}, 90_000);

test("a change's sessions run on the machine that is asked for, and its checkouts go there and come back", async () => {
  const id = "PROJ-AWAY";
  const repo = join(tmp, "repo");
  await runSh(["git", "init", "-b", "main", repo]);
  await writeFile(join(repo, "README.md"), "hello\n");
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "first");
  const created = await post("/api/changes", {
    id,
    checkouts: checkoutsOf([repo]).map((spec) => ({ ...spec, kind: "clone" })),
  });
  expect(created.ok).toBe(true);
  const win = await pair("win");
  dial(win);
  await connected("win");

  const open = (pool: string): Promise<Response> =>
    post(`/api/changes/${id}/terminal/windows`, { action: "new", runner: { pool } });
  const record = async (): Promise<{ checkouts: { home?: string }[] }> =>
    (await (await fetch(`${url}/api/changes/${id}`)).json()) as never;
  const root = `root=checkout&change=${id}&repo=${encodeURIComponent(repo)}`;
  const read = async (file: string): Promise<{ _tag?: string; text?: string; revision?: string }> =>
    (await (await fetch(`${url}/api/files/read?${root}&file=${file}`)).json()) as never;

  // The session is on the worker, in its own copy of the change.
  const windows = (await (await open("mac")).json()) as {
    id: string;
    active: boolean;
  }[];
  const session = windows.find((window) => window.active)!.id;
  const there = join(mac.state, "changes", id);
  const host = await hostOf(mac);
  expect((await host.list()).find((entry) => entry.id === session)).toMatchObject({
    alive: true,
    cwd: there,
  });
  expect((await record()).checkouts[0]?.home).toBe(mac.id);
  expect(await readFile(join(there, "repo", "README.md"), "utf8")).toBe("hello\n");
  expect((await listed()).find((worker) => worker.name === "mac")?.sessions).toBe(1);

  // What the session writes there is what the server shows: the file, and the review's list.
  await host.write(session, "echo from-the-worker > repo/made.txt\n");
  await waitFor(
    "the file to be read through the server",
    async () => (await read("made.txt")).text === "from-the-worker\n",
  );
  const local = await fetch(`${url}/api/ext/review/changes/${id}/local?path=${encodeURIComponent(repo)}`);
  expect(JSON.stringify(await local.json())).toContain("made.txt");
  const listing = await fetch(`${url}/api/files/list?${root}`);
  expect(JSON.stringify(await listing.json())).toContain("made.txt");
  // And a save from the page is written there.
  const saved = await fetch(`${url}/api/files/save`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      root: { _tag: "checkout", change: id, repo },
      file: "made.txt",
      text: "saved from the page\n",
      baseRevision: (await read("made.txt")).revision,
    }),
  });
  expect(saved.ok).toBe(true);
  expect(await readFile(join(there, "repo", "made.txt"), "utf8")).toBe("saved from the page\n");

  // `corvi` in the session reaches this server, through the worker.
  // This checkout's own `corvi`, by its path: a shell's start-up files may put another first.
  const corvi = join(process.cwd(), "apps", "cli-and-mcp", "bin", "corvi");
  await host.write(session, `${corvi} status working --name pi\n`);
  await waitFor("the session's status to arrive", async () => {
    const all = (await (await fetch(`${url}/api/terminals`)).json()) as Record<
      string,
      { id: string; busy: boolean }[]
    >;
    return all[id]?.find((window) => window.id === session)?.busy === true;
  });

  // Not everything: who is paired is not a worker's session's to read or change.
  await host.write(
    session,
    'curl -s -o /dev/null -w "%{http_code}" --unix-socket "${CORVI_URL#unix:}" http://corvi/api/devices > devices.out\n',
  );
  await waitFor("the refused request", async () => existsSync(join(there, "devices.out")));
  await waitFor("its answer", async () => (await readFile(join(there, "devices.out"), "utf8")) === "403");
  // However the path is spelled: one that only becomes that when it is read is not sent on.
  await host.write(
    session,
    'for p in /api/x/../devices /api/./devices/pairing-codes /api/%2e%2e/api/devices /api/x/..%2fworkers; do curl -s -o /dev/null -w "%{http_code} " --path-as-is --unix-socket "${CORVI_URL#unix:}" "http://corvi$p"; done > spelled.out; echo >> spelled.out\n',
  );
  await waitFor("the spelled requests", async () =>
    (await readFile(join(there, "spelled.out"), "utf8").catch(() => "")).endsWith("\n"),
  );
  expect((await readFile(join(there, "spelled.out"), "utf8")).trim()).toBe("403 403 403 502");

  // While a session runs there, the checkouts do not go to another worker.
  const refused = await open("win");
  expect(refused.ok).toBe(false);
  expect(await refused.text()).toContain("still runs");

  // The connection drops; the session lives on, and what it printed meanwhile is not lost.
  macProcess.kill("SIGKILL");
  await macProcess.exited;
  await connected("mac", false);
  await host.write(session, "echo while-$((20 + 22))-away\n");
  macProcess = dial(mac);
  await connected("mac");
  await waitFor("the output from while it was away", async () => {
    const screen = await fetch(`${url}/api/changes/${id}/terminal/screen?window=${session}`);
    return screen.ok && JSON.stringify(await screen.json()).includes("while-42-away");
  });

  // The last session there ends: the checkouts come back to the server, with what was done.
  await host.write(session, "exit\n");
  await waitFor(
    "the checkouts to come back",
    async () => (await record()).checkouts[0]?.home === undefined,
    30_000,
  );
  expect((await read("made.txt")).text).toBe("saved from the page\n");
  expect(existsSync(there)).toBe(false);
  host.close();

  // And another worker goes on from them.
  expect((await open("win")).ok).toBe(true);
  expect((await record()).checkouts[0]?.home).toBe(win.id);
  expect(await readFile(join(win.state, "changes", id, "repo", "made.txt"), "utf8")).toBe(
    "saved from the page\n",
  );
}, 240_000);

test("a change cancelled while its checkouts are away takes them back first, with what was committed there", async () => {
  const id = "PROJ-DONE";
  const repo = join(tmp, "repo-done");
  await runSh(["git", "init", "-b", "main", repo]);
  await writeFile(join(repo, "README.md"), "hello\n");
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "first");
  const spec = checkoutsOf([repo]).map((one) => ({ ...one, kind: "clone" }));
  expect((await post("/api/changes", { id, checkouts: spec })).ok).toBe(true);
  const win = (await listed()).find((worker) => worker.name === "win")!;
  const opened = await post(`/api/changes/${id}/terminal/windows`, {
    action: "new",
    runner: { pool: "win" },
  });
  const session = ((await opened.json()) as { id: string; active: boolean }[]).find((w) => w.active)!.id;
  const there = join(tmp, "worker-win", "changes", id);
  const host = await hostOf({ name: "win", id: win.id, state: join(tmp, "worker-win") });
  await host.write(
    session,
    "cd repo-done && echo work > work.txt && git add . && git -c user.name=t -c user.email=t@example.test commit -q -m made-on-the-worker && touch ../committed\n",
  );
  await waitFor("the commit on the worker", async () => existsSync(join(there, "committed")));
  host.close();

  // The repositories are not changed from here while the checkouts are there.
  const repos = await post(`/api/changes/${id}/repos`, { checkouts: [], force: true });
  expect(repos.ok).toBe(false);
  expect(await repos.text()).toContain("on another machine");

  const cancelled = await post(`/api/changes/${id}/cancel`, { force: true });
  expect(cancelled.ok).toBe(true);
  // The commit made there is in the repository the clone came from, and nothing is left away.
  const log = await runSh(["git", "log", "--all", "--format=%s"], repo);
  expect(log.stdout).toContain("made-on-the-worker");
  expect((await listed()).find((worker) => worker.name === "win")?.changes).not.toContain(id);
  expect(existsSync(there)).toBe(false);
}, 120_000);

test("work for a machine that is away waits, and starts when it is back", async () => {
  const id = "PROJ-WAITS";
  const { path } = (await (await fetch(`${url}/api/settings`)).json()) as { path: string };
  const scripts = join(dirname(path), "workspaces", "default", "scripts");
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, "stay.script.md"), "---\nlabel: stay\ntarget: new\n---\nsleep 600\n");
  const repo = join(tmp, "repo-waits");
  await runSh(["git", "init", "-b", "main", repo]);
  await writeFile(join(repo, "README.md"), "hello\n");
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "first");
  const checkouts = checkoutsOf([repo]).map((one) => ({ ...one, kind: "clone" }));
  expect((await post("/api/changes", { id, checkouts })).ok).toBe(true);
  macProcess.kill("SIGKILL");
  await macProcess.exited;
  await connected("mac", false);
  const asked = await post(`/api/changes/${id}/scripts`, {
    key: "workspace:scripts/stay",
    queue: true,
    runner: { pool: "mac" },
  });
  expect(await asked.json()).toMatchObject({
    started: false,
    queued: { pool: "mac", position: 1, problem: '"mac" cannot be reached now' },
  });
  const pool = async (): Promise<MachinesResponseDto["machines"][number]["pools"][number] | undefined> =>
    (await listed()).find((worker) => worker.name === "mac")?.pools[0];
  expect((await pool())?.queue).toMatchObject([{ change: id, problem: '"mac" cannot be reached now' }]);

  macProcess = dial(mac);
  await connected("mac");
  await waitFor(
    "it to run there",
    async () => ((await pool())?.sessions ?? []).some((session) => session.change === id),
    30_000,
  );
  expect((await pool())?.queue).toEqual([]);
  expect((await post(`/api/changes/${id}/cancel`, { force: true })).ok).toBe(true);
}, 90_000);

test("a worker that will not return is given up, and one that is revoked is cut off", async () => {
  const id = "PROJ-AWAY";
  const record = async (): Promise<{ checkouts: { home?: string }[] }> =>
    (await (await fetch(`${url}/api/changes/${id}`)).json()) as never;
  // The last test left the change's checkouts on the second worker, with a session there.
  const win = (await listed()).find((worker) => worker.name === "win")!;
  expect(win.changes).toEqual([id]);
  expect((await record()).checkouts[0]?.home).toBe(win.id);

  // Given up: the change goes on from the server's copy, and the worker stays paired.
  const gaveUp = await post(`/api/machines/${win.id}/give-up`, {});
  expect(await gaveUp.json()).toEqual({ changes: [id] });
  expect((await record()).checkouts[0]?.home).toBeUndefined();
  expect((await listed()).find((worker) => worker.name === "win")).toMatchObject({
    connected: true,
    changes: [],
  });

  // Revoked: cut off at once, no longer listed, and its process is told it may not come back.
  const revoked = await fetch(`${url}/api/devices/${mac.id}`, { method: "DELETE" });
  expect(((await revoked.json()) as { device: { revokedAt?: string } }).device.revokedAt).toBeDefined();
  await waitFor("the revoked worker to be gone", async () => !(await listed()).some((w) => w.name === "mac"));
  expect(await macProcess.exited).toBe(1);
}, 90_000);

test("a worker's token opens the worker connection and nothing else, and a device's does not open it", async () => {
  const worker = (await (await post("/api/devices/pairing-codes", { role: "worker" })).json()) as {
    code: string;
  };
  const { token } = (await (
    await post("/api/devices/pairing-codes/redeem", { code: worker.code, name: "other" })
  ).json()) as { token: string };
  const device = (await (await post("/api/devices/pairing-codes", {})).json()) as { code: string };
  const person = (await (
    await post("/api/devices/pairing-codes/redeem", { code: device.code, name: "phone" })
  ).json()) as { token: string; device: { role?: string } };
  expect(person.device.role).toBeUndefined();

  const connect = (bearer: string | undefined): Promise<Response> =>
    fetch(`${url}/api/workers/connect?channel=files`, {
      headers: bearer === undefined ? {} : { authorization: `Bearer ${bearer}` },
    });
  // Not an upgrade, so a token that is let in is told to use one.
  expect((await connect(token)).status).toBe(426);
  expect((await connect(person.token)).status).toBe(401);
  expect((await connect(undefined)).status).toBe(401);
  expect((await connect("not-a-token")).status).toBe(401);
}, 60_000);

test("an agent on a worker runs with this machine's login, and its conversation comes back with the checkouts", async () => {
  const id = "PROJ-AGENT";
  const repo = join(tmp, "agent-repo");
  await runSh(["git", "init", "-b", "main", repo]);
  await writeFile(join(repo, "README.md"), "hello\n");
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "first");
  expect(
    (
      await post("/api/changes", {
        id,
        checkouts: checkoutsOf([repo]).map((spec) => ({ ...spec, kind: "clone" })),
      })
    ).ok,
  ).toBe(true);

  // Claude Code's state on the server's machine: a login, and a session that ran in the change.
  const config = join(tmp, "claude");
  const here = await realpath(join(tmp, "changes", id));
  const folderOf = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, "-");
  await mkdir(join(config, "projects", folderOf(here)), { recursive: true });
  await writeFile(join(config, ".credentials.json"), "login-from-the-server\n", { mode: 0o600 });
  // The user's own skills go too; a link among them that leads nowhere does not stand in the way.
  await mkdir(join(config, "skills", "mine"), { recursive: true });
  await writeFile(join(config, "skills", "mine", "SKILL.md"), "mine\n");
  await symlink(join(tmp, "nowhere"), join(config, "skills", "stale"));
  await writeFile(
    join(config, "projects", folderOf(here), "before.jsonl"),
    `${JSON.stringify({ type: "user", cwd: here, message: { role: "user", content: "begun here" } })}\n`,
  );

  // The worker's machine has the program, and no login of its own that Corvi would use: the
  // stand-in says which login it was given, renews it, and writes a session as claude does.
  const box = await pair("box");
  await mkdir(join(box.state, "bin"), { recursive: true });
  await writeFile(
    join(box.state, "bin", "claude"),
    [
      "#!/bin/sh",
      'cat "$CLAUDE_CONFIG_DIR/.credentials.json" > "$PWD/login.out"',
      'ls "$CLAUDE_CONFIG_DIR/projects/$(pwd | sed "s/[^A-Za-z0-9]/-/g")" > "$PWD/sessions.out"',
      'echo renewed-on-the-worker > "$CLAUDE_CONFIG_DIR/.credentials.json"',
      'dir="$CLAUDE_CONFIG_DIR/projects/$(pwd | sed "s/[^A-Za-z0-9]/-/g")"',
      'printf \'{"type":"user","cwd":"%s","message":{"role":"user","content":"made in %s"}}\\n\' "$PWD" "$PWD" > "$dir/there.jsonl"',
      "read line",
      "",
    ].join("\n"),
  );
  await chmod(join(box.state, "bin", "claude"), 0o755);
  dial(box);
  await connected("box");

  const opened = await post(`/api/changes/${id}/harness-window`, {
    harnessProfile: "builtin:claude",
    runner: { pool: "box" },
  });
  expect(await opened.text()).toContain("window");
  const there = join(box.state, "changes", id);
  // Its last step: every file it writes before is whole by then.
  await waitFor(
    "the agent to start on the worker",
    async () =>
      existsSync(
        join(
          box.state,
          "changes",
          ".delivered",
          "agents",
          id,
          "claude",
          "projects",
          folderOf(there),
          "there.jsonl",
        ),
      ),
    30_000,
  );
  expect(await readFile(join(there, "login.out"), "utf8")).toBe("login-from-the-server\n");
  // The change's earlier session is there to resume, as a session of the directory there.
  expect(await readFile(join(there, "sessions.out"), "utf8")).toContain("before.jsonl");
  const state = join(box.state, "changes", ".delivered", "agents", id, "claude");
  expect(
    JSON.parse(await readFile(join(state, "projects", folderOf(there), "before.jsonl"), "utf8")),
  ).toMatchObject({ cwd: there });
  expect(await readFile(join(state, "skills", "mine", "SKILL.md"), "utf8")).toBe("mine\n");
  expect(existsSync(join(state, "skills", "stale"))).toBe(false);
  // Trusted there before it opened, so it does not stop on its own question.
  const trusted = await readFile(join(state, ".claude.json"), "utf8");
  expect(trusted).toContain(join(box.state, "changes"));
  // Its clones too: claude asks about each repository by itself.
  expect(trusted).toContain(JSON.stringify(join(there, "agent-repo")));

  // The login it renewed there becomes this machine's too, while the change is still away.
  await waitFor(
    "the renewed login to arrive",
    async () => (await readFile(join(config, ".credentials.json"), "utf8")) === "renewed-on-the-worker\n",
    60_000,
  );
  expect(existsSync(state)).toBe(true);

  // The agent ends: its conversation is this machine's, as one of the change's directory here.
  const host = await hostOf(box);
  const session = (await host.list()).find((entry) => entry.alive && entry.cwd === there)!.id;
  await host.write(session, "\n");
  await waitFor(
    "the checkouts to come back",
    async () =>
      ((await (await fetch(`${url}/api/changes/${id}`)).json()) as { checkouts: { home?: string }[] })
        .checkouts[0]?.home === undefined,
    30_000,
  );
  host.close();
  expect(
    JSON.parse(await readFile(join(config, "projects", folderOf(here), "there.jsonl"), "utf8")),
  ).toMatchObject({ cwd: here, message: { content: `made in ${here}` } });
  // And nothing of the login is left on the worker.
  await waitFor("the worker's copy to go", async () => !existsSync(state));
}, 180_000);

/** A change with one clone, for an agent on a worker. */
const changeOf = async (id: string): Promise<{ readonly here: string }> => {
  const repo = join(tmp, `${id}-repo`);
  await runSh(["git", "init", "-b", "main", repo]);
  await writeFile(join(repo, "README.md"), "hello\n");
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "first");
  const made = await post("/api/changes", {
    id,
    checkouts: checkoutsOf([repo]).map((spec) => ({ ...spec, kind: "clone" })),
  });
  expect(made.ok).toBe(true);
  return { here: await realpath(join(tmp, "changes", id)) };
};

const program = async (dir: string, name: string, lines: readonly string[]): Promise<void> => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), [...lines, ""].join("\n"));
  await chmod(join(dir, name), 0o755);
};

const openAgent = async (id: string, harness: string, worker: string): Promise<void> => {
  const opened = await post(`/api/changes/${id}/harness-window`, {
    harnessProfile: `builtin:${harness}`,
    runner: { pool: worker },
  });
  expect(await opened.text()).toContain("window");
};

/** End what runs in the change on the worker, and wait for its checkouts to be back. */
const endAgent = async (id: string, worker: Paired): Promise<void> => {
  const there = join(worker.state, "changes", id);
  const host = await hostOf(worker);
  for (const session of (await host.list()).filter((entry) => entry.alive && entry.cwd === there))
    await host.write(session.id, "\n");
  await waitFor(
    "the checkouts to come back",
    async () =>
      ((await (await fetch(`${url}/api/changes/${id}`)).json()) as { checkouts: { home?: string }[] })
        .checkouts[0]?.home === undefined,
    60_000,
  );
  host.close();
};

/** The one link of this name below a directory. */
const waitForLink = async (root: string, name: string): Promise<string> => {
  const found = [
    ...new Bun.Glob(`harnesses/**/${name}`).scanSync({ cwd: root, dot: true, onlyFiles: false }),
  ];
  expect(found).toHaveLength(1);
  return join(root, found[0]!);
};

test("pi on a worker writes its login through its generated directory, and its session comes back", async () => {
  const id = "PROJ-PI";
  const { here } = await changeOf(id);
  const agentDir = join(tmp, "pi-agent");
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await writeFile(join(agentDir, "auth.json"), "pi-login\n", { mode: 0o600 });
  await writeFile(join(agentDir, "extensions", "mine.ts"), "export default () => {};\n");
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ packages: ["npm:@example/tools@1.0.0", "/srv/only-here"] }),
  );
  await writeFile(join(agentDir, "trust.json"), JSON.stringify({ [here]: true, "/srv/private": true }));
  const pibox = await pair("pibox");
  const there = join(pibox.state, "changes", id);
  const name = (cwd: string): string => `--${cwd.replace(/^\//, "").replace(/[/:]/g, "-")}--`;
  await program(join(pibox.state, "bin"), "pi", [
    "#!/bin/sh",
    'cd "$PWD"',
    'cp "$PI_CODING_AGENT_DIR/auth.json" login.out',
    `echo ${KEYS} > keys.out`,
    'echo "${PI_CODING_AGENT_SESSION_DIR-unset}" > sessions.out',
    'cp "$PI_CODING_AGENT_DIR/settings.json" settings.out',
    'cp "$PI_CODING_AGENT_DIR/trust.json" trust.out',
    'mkdir -p "$PI_CODING_AGENT_DIR/npm/node_modules" && echo made > npm.out',
    'echo pi-renewed > "$PI_CODING_AGENT_DIR/auth.json"',
    `dir="$PI_CODING_AGENT_DIR/sessions/${name(there)}"`,
    'mkdir -p "$dir"',
    'printf \'{"type":"session","id":"p1","cwd":"%s"}\\n\' "$PWD" > "$dir/p1.jsonl"',
    "touch ready",
    "read line",
  ]);
  // That machine's own user keeps their sessions elsewhere, which would win.
  const own = { ...THEIR_KEYS, PI_CODING_AGENT_SESSION_DIR: join(tmp, "their-sessions") };
  dialWith(pibox, own);
  await connected("pibox");
  await openAgent(id, "pi", "pibox");
  await waitFor("pi to start on the worker", async () => existsSync(join(there, "ready")), 30_000);
  expect(await readFile(join(there, "login.out"), "utf8")).toBe("pi-login\n");
  expect(existsSync(join(there, "npm.out"))).toBe(true);
  expect(JSON.parse(await readFile(join(there, "trust.out"), "utf8"))).toEqual({ [there]: true });
  // Nothing it was pointed at is this machine's.
  const settings = await readFile(join(there, "settings.out"), "utf8");
  expect(settings).toContain("npm:@example/tools@1.0.0");
  expect(settings).not.toContain("/srv/only-here");
  expect(settings).not.toContain(agentDir);
  const state = join(pibox.state, "changes", ".delivered", "agents", id, "pi");
  expect(settings).toContain(join(state, "extensions"));
  expect(await readFile(join(there, "sessions.out"), "utf8")).toBe("unset\n");

  expect(await readFile(join(there, "keys.out"), "utf8")).toBe("unset the-server-s\n");

  // A shell opened beside it leaves what the running pi reads as it was made for this machine.
  const generated = await waitForLink(join(pibox.state, "changes", ".delivered"), "auth.json");
  const shell = await post(`/api/changes/${id}/terminal/windows`, {
    action: "new",
    runner: { pool: "pibox" },
  });
  const windows = (await shell.json()) as { id: string; active: boolean }[];
  expect(await readlink(generated)).toBe(join(state, "auth.json"));
  const host = await hostOf(pibox);
  // That machine's own keys are a plain shell's to use.
  await host.write(windows.find((window) => window.active)!.id, `echo ${KEYS} > shell.out; exit\n`);
  await waitFor(
    "the shell's answer",
    async () =>
      (await readFile(join(there, "shell.out"), "utf8").catch(() => "")) === "the-worker-s the-worker-s\n",
    30_000,
  );
  host.close();

  await endAgent(id, pibox);
  expect(await readFile(join(agentDir, "auth.json"), "utf8")).toBe("pi-renewed\n");
  expect(
    JSON.parse(await readFile(join(agentDir, "sessions", name(here), "p1.jsonl"), "utf8")),
  ).toMatchObject({ cwd: here });
  await waitFor("the worker's copy to go", async () => !existsSync(state));
}, 180_000);

test("a login made on a worker, for a program that keeps its own in a keyring, is given to the next stay", async () => {
  const id = "PROJ-AGY";
  await changeOf(id);
  const agybox = await pair("agybox");
  const there = join(agybox.state, "changes", id);
  await program(join(agybox.state, "bin"), "agy", [
    "#!/bin/sh",
    'state="${1#--gemini_dir=}/antigravity-cli"',
    'mkdir -p "$state"',
    'cat "$state/antigravity-oauth-token" > login.out 2>/dev/null || echo none > login.out',
    'echo made-there > "$state/antigravity-oauth-token"',
    "touch ready",
    "read line",
    "rm ready",
  ]);
  dial(agybox);
  await connected("agybox");
  for (const login of ["none\n", "made-there\n"]) {
    await openAgent(id, "antigravity", "agybox");
    await waitFor("agy to start on the worker", async () => existsSync(join(there, "ready")), 30_000);
    expect(await readFile(join(there, "login.out"), "utf8")).toBe(login);
    await endAgent(id, agybox);
  }
  // Kept by Corvi, for this user alone; the program here is not given a login it did not make.
  expect(existsSync(join(tmp, "home", ".gemini"))).toBe(false);
  const kept = [...new Bun.Glob("**/antigravity-oauth-token").scanSync({ cwd: tmp, dot: true })].filter(
    (path) => path.includes("away-logins"),
  );
  expect(kept).toHaveLength(1);
  expect((await stat(join(tmp, kept[0]!))).mode & 0o777).toBe(0o600);
}, 240_000);

test("a worker that is revoked removes the logins it was given", async () => {
  const id = "PROJ-REVOKED";
  await changeOf(id);
  const lost = await pair("lost");
  const there = join(lost.state, "changes", id);
  await program(join(lost.state, "bin"), "claude", [
    "#!/bin/sh",
    `echo ${KEYS} > keys.out`,
    "touch ready",
    "read line",
  ]);
  const proc = dialWith(lost, THEIR_KEYS);
  await connected("lost");
  await openAgent(id, "claude", "lost");
  await waitFor("claude to start on the worker", async () => existsSync(join(there, "ready")), 30_000);
  // Claude Code takes no login from the second one, so that machine's stays.
  expect(await readFile(join(there, "keys.out"), "utf8")).toBe("unset the-worker-s\n");
  const agents = join(lost.state, "changes", ".delivered", "agents");
  expect(existsSync(join(agents, id, "claude"))).toBe(true);
  await fetch(`${url}/api/devices/${lost.id}`, { method: "DELETE" });
  expect(await proc.exited).toBe(1);
  expect(existsSync(agents)).toBe(false);
}, 120_000);

test("a worker given up while it was away loses the logins it holds when it is back", async () => {
  const id = "PROJ-LEFT";
  await changeOf(id);
  const left = await pair("left");
  const there = join(left.state, "changes", id);
  await program(join(left.state, "bin"), "claude", ["#!/bin/sh", "touch ready", "read line"]);
  const proc = dial(left);
  await connected("left");
  await openAgent(id, "claude", "left");
  await waitFor("claude to start on the worker", async () => existsSync(join(there, "ready")), 30_000);
  proc.kill();
  await connected("left", false);
  await post(`/api/machines/${left.id}/give-up`, {});
  const state = join(left.state, "changes", ".delivered", "agents", id);
  expect(existsSync(state)).toBe(true);
  dial(left);
  await connected("left");
  await waitFor("what it held to go", async () => !existsSync(state), 30_000);
}, 120_000);

/** The installed opencode on both machines, each on the database it is pointed at, with a made-up
 * key; only the agent itself is a stand-in, so no model is asked. */
const realOpencode = Bun.which("opencode");
test.skipIf(realOpencode === null)(
  "opencode on a worker is asked for its login and its sessions, there and back",
  async () => {
    const id = "PROJ-OC";
    const { here } = await changeOf(id);
    const ask = (args: readonly string[], stdin = ""): string => {
      const ran = Bun.spawnSync([realOpencode!, ...args], {
        cwd: join(tmp, "home"),
        env: {
          PATH: process.env.PATH ?? "",
          HOME: join(tmp, "home"),
          OPENCODE_DB: join(tmp, "opencode", "opencode.db"),
        },
        stdin: Buffer.from(stdin),
      });
      if (ran.exitCode !== 0) throw new Error(ran.stderr.toString());
      return ran.stdout.toString();
    };
    const create = (title: string, directory: string): string[] => [
      "api",
      "--standalone",
      "session.create",
      "--data",
      JSON.stringify({ title, location: { directory } }),
    ];
    await mkdir(join(tmp, "opencode"), { recursive: true });
    const key = { type: "key", key: "made-up-key" };
    ask(
      ["auth", "import", "--standalone"],
      JSON.stringify([
        { id: "cred_made_up", integrationID: "anthropic", label: "made up", active: true, value: key },
      ]),
    );
    ask(create("from here", here));

    const ocbox = await pair("ocbox");
    const there = join(ocbox.state, "changes", id);
    await program(join(ocbox.state, "bin"), "opencode", [
      "#!/bin/sh",
      `case "$1" in auth|api|session) exec "${realOpencode}" "$@";; esac`,
      `"${realOpencode}" auth export --standalone > login.out`,
      `"${realOpencode}" api --standalone GET "/api/session?limit=100" > sessions.out`,
      `"${realOpencode}" ${create("from there", there)
        .map((word) => `'${word}'`)
        .join(" ")} > made.out`,
      "touch ready",
      "read line",
    ]);
    dial(ocbox);
    await connected("ocbox");
    await openAgent(id, "opencode", "ocbox");
    await waitFor("opencode to start on the worker", async () => existsSync(join(there, "ready")), 60_000);
    expect(await readFile(join(there, "login.out"), "utf8")).toContain("made-up-key");
    type Sessions = { data: { title: string; location: { directory: string } }[] };
    const went = JSON.parse(await readFile(join(there, "sessions.out"), "utf8")) as Sessions;
    expect(went.data.map((one) => [one.title, one.location.directory])).toEqual([["from here", there]]);

    await endAgent(id, ocbox);
    const back = JSON.parse(ask(["api", "--standalone", "GET", "/api/session?limit=100"])) as Sessions;
    expect(back.data.map((one) => [one.title, one.location.directory]).sort()).toEqual([
      ["from here", here],
      ["from there", here],
    ]);
  },
  240_000,
);

/** A stand-in opencode, as far as Corvi asks it: a login and sessions in the file `OPENCODE_DB`
 * names. What starts it without a command it knows is the agent. */
const opencodeStandIn = (agent: readonly string[]): readonly string[] => [
  "#!/bin/sh",
  `echo ${KEYS} 2>/dev/null >> "$OPENCODE_DB.keys"`,
  'case "$1" in auth|api|session) ;; *)',
  ...agent,
  "exit;; esac",
  `exec node -e '
const fs = require("node:fs");
const path = require("node:path");
const file = process.env.OPENCODE_DB;
const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return { auth: [], sessions: [] }; } };
const write = (db) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(db)); };
const args = process.argv.slice(1).filter((one) => one !== "--standalone");
const db = read();
const said = args.slice(0, 2).join(" ");
if (said === "auth export") console.log(JSON.stringify(db.auth));
else if (said === "auth import") {
  const given = JSON.parse(fs.readFileSync(0, "utf8"));
  write({ ...db, auth: [...db.auth, ...given.filter((one) => !db.auth.some((other) => other.id === one.id))] });
} else if (said === "api DELETE") write({ ...db, auth: db.auth.filter((one) => !args[2].endsWith("/" + one.id)) });
else if (said === "api GET") console.log(JSON.stringify({ data: db.sessions.map((one) => ({ id: one.info.id, location: { directory: one.info.directory } })) }));
else if (said === "session export") console.log(JSON.stringify(db.sessions.find((one) => one.info.id === args[2])));
else if (said === "session delete") write({ ...db, sessions: db.sessions.filter((one) => one.info.id !== args[2]) });
else if (said === "session import") {
  const one = JSON.parse(fs.readFileSync(args[2], "utf8"));
  one.info.directory = args[4];
  write({ ...db, sessions: [...db.sessions, one] });
} else process.exit(2);
' -- "$@"`,
];

const oauth = (access: string): object => ({
  id: "cred_1",
  integrationID: "anthropic",
  label: "made up",
  active: true,
  value: { type: "oauth", access },
});

test("a program that is asked for its login has it followed while away, and one made there kept", async () => {
  const id = "PROJ-ASK";
  await changeOf(id);
  const database = join(tmp, "opencode", "opencode.db");
  const accessHere = async (): Promise<string[]> =>
    (
      JSON.parse(await readFile(database, "utf8").catch(() => '{"auth":[]}')) as {
        auth: { value: { access?: string; key?: string } }[];
      }
    ).auth.map((one) => one.value.access ?? one.value.key ?? "");
  const askbox = await pair("askbox");
  const there = join(askbox.state, "changes", id);
  const setLogin = (login: object): string =>
    `echo '${JSON.stringify({ auth: [login], sessions: [] })}' > "$OPENCODE_DB"`;
  await rm(database, { force: true });
  await program(join(tmp, "server-bin"), "opencode", opencodeStandIn(["exit 0"]));
  const onWorker = (login: object): Promise<void> =>
    program(
      join(askbox.state, "bin"),
      "opencode",
      opencodeStandIn([
        'cp "$OPENCODE_DB" login.out 2>/dev/null || echo none > login.out',
        'sort -u "$OPENCODE_DB.keys" > keys.out',
        setLogin(login),
        "touch ready",
        "read line",
        "rm ready",
      ]),
    );
  try {
    dialWith(askbox, THEIR_KEYS);
    await connected("askbox");
    const ready = (): Promise<void> =>
      waitFor("opencode to start on the worker", async () => existsSync(join(there, "ready")), 30_000);

    // None here, and a key made there: this machine has it once the change is back.
    await onWorker({ ...oauth(""), value: { type: "key", key: "made-there" } });
    await openAgent(id, "opencode", "askbox");
    await ready();
    expect(await readFile(join(there, "login.out"), "utf8")).toBe("none\n");
    // As the agent, and before that each time it was asked.
    expect(await readFile(join(there, "keys.out"), "utf8")).toBe("unset the-server-s\n");
    await endAgent(id, askbox);
    expect(await accessHere()).toEqual(["made-there"]);

    // A key here that is replaced there comes back too, though a key is not followed meanwhile.
    await onWorker(oauth("granted-there"));
    await openAgent(id, "opencode", "askbox");
    await ready();
    expect(await readFile(join(there, "login.out"), "utf8")).toContain("made-there");
    await endAgent(id, askbox);
    expect(await accessHere()).toEqual(["granted-there"]);

    // One that renews is here while the agent still runs there.
    await onWorker(oauth("renewed-there"));
    await openAgent(id, "opencode", "askbox");
    await ready();
    await waitFor(
      "the renewed login to be here",
      async () => (await accessHere()).includes("renewed-there"),
      60_000,
    );
    await endAgent(id, askbox);
  } finally {
    await rm(join(tmp, "server-bin", "opencode"), { force: true });
    await rm(database, { force: true });
  }
}, 300_000);

test("a worker does not start without the programs a checkout is moved with", async () => {
  const state = join(tmp, "worker-unfit");
  await mkdir(join(state, "bin"), { recursive: true });
  await writeFile(join(state, "worker.json"), JSON.stringify({ url, token: "none" }));
  await symlink(Bun.which("tar")!, join(state, "bin", "tar"));
  const [node, ...args] = workerCommand(state, "start");
  const started = Bun.spawnSync([Bun.which(node!)!, ...args], { env: { PATH: join(state, "bin") } });
  expect(started.exitCode).toBe(1);
  expect(started.stderr.toString()).toContain("git not found on ");
}, 60_000);

/** Where a change's checkouts are, by the change's record: a worker's id, or undefined for here. */
const homeOf = async (id: string): Promise<string | undefined> =>
  ((await (await fetch(`${url}/api/changes/${id}`)).json()) as { checkouts: { home?: string }[] })
    .checkouts[0]?.home;

const openShell = (id: string, worker: string): Promise<Response> =>
  post(`/api/changes/${id}/terminal/windows`, { action: "new", runner: { pool: worker } });

const activeOf = async (opened: Response): Promise<string> => {
  const said = await opened.text();
  expect({ ok: opened.ok, said }).toMatchObject({ ok: true });
  return (JSON.parse(said) as { id: string; active: boolean }[]).find((window) => window.active)!.id;
};

/** What runs in a change's directory on a worker, as its own host says. */
const aliveIn = async (id: string, worker: Paired): Promise<number> => {
  const host = await hostOf(worker);
  const there = join(worker.state, "changes", id);
  const alive = (await host.list()).filter((entry) => entry.alive && entry.cwd.startsWith(there));
  host.close();
  return alive.length;
};

/** A worker whose `tar`, which every copy there goes through, a test can stop in the middle of one
 * copy or make fail: the order two things happen in is then the test's, without a sleep. */
const gatedTar = async (
  worker: Paired,
): Promise<{
  /** Stop the next copy in a directory that has `where` in it: `-cf` leaves the worker, `-xf`
   * arrives. Answers when it is stopped; `release` lets it go on. */
  readonly hold: (direction: "-cf" | "-xf", where: string) => Promise<void>;
  readonly held: () => Promise<void>;
  readonly release: () => Promise<void>;
  /** Have every copy that leaves fail, or none. */
  readonly fail: (failing: boolean) => Promise<void>;
  readonly failures: () => Promise<number>;
}> => {
  const at = (name: string): string => join(worker.state, `tar-${name}`);
  await program(join(worker.state, "bin"), "tar", [
    "#!/bin/sh",
    `if [ "$1" = -cf ] && [ -f '${at("fail")}' ]; then echo failed >> '${at("failed")}'; echo "no copy today" >&2; exit 1; fi`,
    `if [ -f '${at("hold")}' ]; then`,
    `  read -r direction where < '${at("hold")}'`,
    '  if [ "$1" = "$direction" ]; then case "$PWD" in *"$where"*)',
    `    : > '${at("held")}'`,
    `    while [ -f '${at("hold")}' ]; do sleep 0.05; done ;;`,
    "  esac; fi",
    "fi",
    `exec '${Bun.which("tar")}' "$@"`,
  ]);
  return {
    hold: async (direction, where) => {
      await rm(at("held"), { force: true });
      await writeFile(at("hold"), `${direction} ${where}\n`);
    },
    held: () => waitFor("a copy to be stopped", async () => existsSync(at("held")), 30_000),
    release: () => rm(at("hold"), { force: true }),
    fail: async (failing) => {
      if (failing) await writeFile(at("fail"), "");
      else await rm(at("fail"), { force: true });
    },
    failures: async () =>
      (await readFile(at("failed"), "utf8").catch(() => "")).split("\n").filter(Boolean).length,
  };
};

test("a session asked for while the checkouts are being taken back waits for them, and loses nothing", async () => {
  const id = "PROJ-RETURNING";
  await changeOf(id);
  const slow = await pair("slow");
  const tar = await gatedTar(slow);
  dial(slow);
  await connected("slow");
  const there = join(slow.state, "changes", id);
  const work = join(`${id}-repo`, "work.txt");

  const first = await activeOf(await openShell(id, "slow"));
  const host = await hostOf(slow);
  await tar.hold("-cf", id);
  await host.write(first, `echo done-there > ${work}; exit\n`);
  // The first session ended, and its files are on their way back.
  await tar.held();
  let answered = false;
  const second = openShell(id, "slow").finally(() => (answered = true));
  // Room for the session to open in the copy that is being taken away, which it must not.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(answered).toBe(false);
  await tar.release();

  const session = await activeOf(await second);
  expect(await homeOf(id)).toBe(slow.id);
  expect(await readFile(join(there, work), "utf8")).toBe("done-there\n");
  await host.write(session, `cat ${work} > seen.out; exit\n`);
  await waitFor("the checkouts to come back", async () => (await homeOf(id)) === undefined, 30_000);
  host.close();
  expect(await readFile(join(tmp, "changes", id, work), "utf8")).toBe("done-there\n");
}, 120_000);

test("two sessions asked for at once on two workers: one opens, and the files are in one place", async () => {
  const id = "PROJ-BOTH";
  await changeOf(id);
  const names = ["one", "two"] as const;
  const pairs = [await pair("one"), await pair("two")];
  for (const worker of pairs) {
    dial(worker);
    await connected(worker.name);
  }
  const answers = await Promise.all(names.map((name) => openShell(id, name)));
  expect(answers.map((answer) => answer.ok).sort()).toEqual([false, true]);
  const won = answers.findIndex((answer) => answer.ok);
  expect(await answers[1 - won]!.text()).toContain("still runs");
  expect(await homeOf(id)).toBe(pairs[won]!.id);
  expect(existsSync(join(pairs[won]!.state, "changes", id))).toBe(true);
  expect(existsSync(join(pairs[1 - won]!.state, "changes", id))).toBe(false);
  expect(await aliveIn(id, pairs[1 - won]!)).toBe(0);
}, 120_000);

test("an agent being opened on a worker is refused when the change leaves it meanwhile", async () => {
  const going = await pair("going");
  const tar = await gatedTar(going);
  await program(join(going.state, "bin"), "claude", ["#!/bin/sh", "read line"]);
  dial(going);
  await connected("going");
  const ways: readonly (readonly [string, (id: string) => Promise<Response>])[] = [
    ["PROJ-GIVEN-UP", () => post(`/api/machines/${going.id}/give-up`, {})],
    ["PROJ-CANCELLED", (id) => post(`/api/changes/${id}/cancel`, { force: true })],
  ];
  for (const [id, leave] of ways) {
    await changeOf(id);
    // The checkouts are there by the time the agent's own state is copied.
    await tar.hold("-xf", ".delivered/agents");
    const opening = post(`/api/changes/${id}/harness-window`, {
      harnessProfile: "builtin:claude",
      runner: { pool: "going" },
    });
    await tar.held();
    expect(await homeOf(id)).toBe(going.id);
    const left = leave(id);
    // Room for the request to arrive and take the next turn: nothing says that it waits.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await tar.release();
    const opened = await opening;
    expect((await left).ok).toBe(true);
    expect({ id, alive: await aliveIn(id, going) }).toEqual({ id, alive: 0 });
    // Giving up takes the next turn at once. A cancellation looks at the checkouts first, so on a slow
    // machine the agent may have opened before it, and is then ended by it.
    if (id === "PROJ-GIVEN-UP") expect(opened.ok).toBe(false);
  }
}, 180_000);

test("a worker whose state is behind a link names its directories as they really are", async () => {
  const id = "PROJ-LINKED";
  await changeOf(id);
  await mkdir(join(tmp, "really"));
  await symlink(join(tmp, "really"), join(tmp, "worker-linked"));
  const linked = await pair("linked");
  dial(linked);
  await connected("linked");
  const session = await activeOf(await openShell(id, "linked"));
  const host = await hostOf(linked);
  expect((await host.list()).find((entry) => entry.id === session)?.cwd).toBe(
    join(tmp, "really", "changes", id),
  );
  // What git says there is said here as this machine's.
  await host.write(session, `cd ${id}-repo && echo changed > README.md && touch ../changed\n`);
  await waitFor("the edit", async () => existsSync(join(tmp, "really", "changes", id, "changed")));
  const repo = encodeURIComponent(join(tmp, `${id}-repo`));
  const local = await fetch(`${url}/api/ext/review/changes/${id}/local?path=${repo}`);
  const said = JSON.stringify(await local.json());
  expect(said).toContain("README.md");
  expect(said).not.toContain(join(tmp, "really"));
  await host.write(session, "exit\n");
  host.close();
  await waitFor("the checkouts to come back", async () => (await homeOf(id)) === undefined, 30_000);
}, 120_000);

test("a return that fails is tried again until it succeeds, with what was done there", async () => {
  const id = "PROJ-STUCK";
  await changeOf(id);
  const stuck = await pair("stuck");
  const tar = await gatedTar(stuck);
  dial(stuck);
  await connected("stuck");
  const work = join(`${id}-repo`, "work.txt");
  const session = await activeOf(await openShell(id, "stuck"));
  await tar.fail(true);
  const host = await hostOf(stuck);
  await host.write(session, `echo kept > ${work}; exit\n`);
  host.close();
  await waitFor("two tries to fail", async () => (await tar.failures()) >= 2, 45_000);
  expect(await homeOf(id)).toBe(stuck.id);
  await tar.fail(false);
  await waitFor("the checkouts to come back", async () => (await homeOf(id)) === undefined, 45_000);
  expect(await readFile(join(tmp, "changes", id, work), "utf8")).toBe("kept\n");
}, 150_000);

test("a subagent is refused on a worker without its program, and what it reads there names that machine's paths", async () => {
  const id = "PROJ-PATHS";
  const { here } = await changeOf(id);
  const bare = await pair("bare");
  // Only the programs named here are on its PATH: an agent of whoever runs the suite may be installed
  // anywhere, beside their node or among the system's.
  await mkdir(join(bare.state, "bin"), { recursive: true });
  for (const name of ["node", "git", "tar", "sh", "bash", "ps", "touch", "cat"])
    await symlink(Bun.which(name)!, join(bare.state, "bin", name));
  dialWith(bare, { PATH: join(bare.state, "bin") });
  await connected("bare");
  const there = join(bare.state, "changes", id);
  const repo = `${id}-repo`;
  const workspaceFile = async (file: string, content: string): Promise<void> => {
    const written = await post("/api/files/create", {
      root: { _tag: "workspace", workspace: "default" },
      file,
      content,
    });
    expect({ file, status: written.status }).toEqual({ file, status: 200 });
  };
  await workspaceFile(
    "subagents/reader.subagent.md",
    "---\nlabel: Reader\nharness: pi\n---\nRead {plan} in {dir}.\n",
  );
  await workspaceFile(
    "scripts/where.script.md",
    `---\nlabel: Where\ntarget: active\n---\ncd {checkout}/${repo} && pwd > where.out\n`,
  );
  const create = (): Promise<Response> =>
    post(`/api/changes/${id}/subagents`, { profile: "workspace:reader", runner: { pool: "bare" } });

  // Refused by name, before anything moves; nothing of it is left.
  const refused = await create();
  expect(refused.ok).toBe(false);
  expect(((await refused.json()) as { error: string }).error).toContain(
    '`pi` is not on the PATH of the machine "bare"',
  );
  const left = (await (await fetch(`${url}/api/changes/${id}/subagents`)).json()) as { instances: unknown[] };
  expect(left.instances).toEqual([]);
  expect(await homeOf(id)).toBeUndefined();

  // With the program there it opens, and the message it asks for is about its own machine.
  await program(join(bare.state, "bin"), "pi", ["#!/bin/sh", "touch ready", "read line"]);
  const made = await create();
  const said = await made.text();
  expect({ ok: made.ok, said }).toMatchObject({ ok: true });
  const subagent = (JSON.parse(said) as { id: string }).id;
  const next = await fetch(`${url}/api/changes/${id}/subagents/${subagent}/next`);
  expect(((await next.json()) as { message: { body: string } }).message.body).toBe(
    `Read ${there}/PLAN.md in ${there}.`,
  );
  // Kept as it was written: the record is this machine's.
  const kept = await (await fetch(`${url}/api/changes/${id}/subagents/${subagent}`)).text();
  expect(kept).toContain(`Read ${join(tmp, "changes", id)}/PLAN.md`);

  // A script typed into a shell there goes to that machine's clone.
  const shell = await activeOf(await openShell(id, "bare"));
  const ran = await post(`/api/changes/${id}/scripts`, { key: "workspace:where", window: shell });
  expect({ ok: ran.ok, said: await ran.text() }).toMatchObject({ ok: true });
  await waitFor("the script to run there", async () => existsSync(join(there, repo, "where.out")), 30_000);
  expect((await readFile(join(there, repo, "where.out"), "utf8")).trim()).toBe(join(there, repo));

  // And so does a step of the change's workflow.
  const attached = await post(`/api/changes/${id}/workflow/attach`, { template: "feature" });
  expect({ ok: attached.ok, said: await attached.text() }).toMatchObject({ ok: true });
  const step = await (await fetch(`${url}/api/changes/${id}/workflow/guide?part=step`)).text();
  expect(step).toContain(`${there}/PLAN.md`);
  expect(step).not.toContain(here);
}, 150_000);
