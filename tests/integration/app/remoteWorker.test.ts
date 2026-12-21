import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { WorkersResponseDto } from "@corvi/contracts/runners";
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
  return { name, state, id };
};

/** Start a paired worker's process: the one that dials the server. Its host outlives it. */
const dial = (worker: Paired, ...labels: string[]): ReturnType<typeof Bun.spawn> => {
  const proc = Bun.spawn(
    workerCommand(worker.state, "start", ...labels.flatMap((label) => ["--label", label])),
    {
      // Its own programs first, as that machine would have them, and a shell with no start-up
      // files of whoever runs the suite.
      env: {
        ...process.env,
        PATH: `${join(worker.state, "bin")}:${process.env.PATH ?? ""}`,
        ZDOTDIR: join(worker.state, "zdotdir"),
      },
      stdout: process.env.CORVI_TEST_LOUD ? "inherit" : "ignore",
      stderr: process.env.CORVI_TEST_LOUD ? "inherit" : "ignore",
    },
  );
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

const listed = async (): Promise<WorkersResponseDto["workers"]> =>
  ((await (await fetch(`${url}/api/workers`)).json()) as WorkersResponseDto).workers;

beforeAll(async () => {
  tmp = await testTempDir("remote-worker");
  ({ server, url } = await startTestServer(tmp));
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

test("a paired worker connects and is listed with what it is and what it was started with", async () => {
  mac = await pair("mac");
  macProcess = dial(mac, "os=darwin", "gpu=yes");
  await connected("mac");
  const [local, remote] = await listed();
  expect(local).toMatchObject({ id: "local", local: true });
  expect(remote).toMatchObject({ id: mac.id, name: "mac", local: false, connected: true, sessions: 0 });
  // Its own labels stand over what its host says of the machine.
  expect(remote?.labels).toMatchObject({ os: "darwin", gpu: "yes", arch: process.arch });
  expect(remote?.backends).toContain("host");
  expect(remote?.differences).toEqual([]);
}, 90_000);

test("a change's sessions run on the worker a label picks, and its checkouts go there and come back", async () => {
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
  dial(win, "os=windows");
  await connected("win");

  const open = (selector: Record<string, string>): Promise<Response> =>
    post(`/api/changes/${id}/terminal/windows`, { action: "new", runner: { selector } });
  const record = async (): Promise<{ checkouts: { home?: string }[] }> =>
    (await (await fetch(`${url}/api/changes/${id}`)).json()) as never;
  const root = `root=checkout&change=${id}&repo=${encodeURIComponent(repo)}`;
  const read = async (file: string): Promise<{ _tag?: string; text?: string; revision?: string }> =>
    (await (await fetch(`${url}/api/files/read?${root}&file=${file}`)).json()) as never;

  // Opened by label: the session is on the worker, in its own copy of the change.
  const windows = (await (await open({ os: "darwin" })).json()) as { id: string; active: boolean }[];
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

  // An agent whose program cannot be pointed at a state of its own is not opened there.
  const agent = await post(`/api/changes/${id}/harness-window`, {
    harnessProfile: "builtin:pi",
    runner: { selector: { os: "darwin" } },
  });
  expect(agent.ok).toBe(false);
  expect(await agent.text()).toContain("keeps them where Corvi cannot give them");

  // While a session runs there, the checkouts do not go to another worker.
  const refused = await open({ os: "windows" });
  expect(refused.ok).toBe(false);
  expect(await refused.text()).toContain("still runs");

  // The connection drops; the session lives on, and what it printed meanwhile is not lost.
  macProcess.kill("SIGKILL");
  await macProcess.exited;
  await connected("mac", false);
  await host.write(session, "echo while-$((20 + 22))-away\n");
  macProcess = dial(mac, "os=darwin", "gpu=yes");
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
  expect((await open({ os: "windows" })).ok).toBe(true);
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
    runner: { worker: "win" },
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
  expect(await repos.text()).toContain("on a worker of another machine");

  const cancelled = await post(`/api/changes/${id}/cancel`, { force: true });
  expect(cancelled.ok).toBe(true);
  // The commit made there is in the repository the clone came from, and nothing is left away.
  const log = await runSh(["git", "log", "--all", "--format=%s"], repo);
  expect(log.stdout).toContain("made-on-the-worker");
  expect((await listed()).find((worker) => worker.name === "win")?.changes).not.toContain(id);
  expect(existsSync(there)).toBe(false);
}, 120_000);

test("a worker that will not return is given up, and one that is revoked is cut off", async () => {
  const id = "PROJ-AWAY";
  const record = async (): Promise<{ checkouts: { home?: string }[] }> =>
    (await (await fetch(`${url}/api/changes/${id}`)).json()) as never;
  // The last test left the change's checkouts on the second worker, with a session there.
  const win = (await listed()).find((worker) => worker.name === "win")!;
  expect(win.changes).toEqual([id]);
  expect((await record()).checkouts[0]?.home).toBe(win.id);

  // Given up: the change goes on from the server's copy, and the worker stays paired.
  const gaveUp = await post(`/api/workers/${win.id}/give-up`, {});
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
  dial(box, "os=box");
  await connected("box");

  const opened = await post(`/api/changes/${id}/harness-window`, {
    harnessProfile: "builtin:claude",
    runner: { selector: { os: "box" } },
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
  expect(await readFile(join(state, ".claude.json"), "utf8")).toContain(join(box.state, "changes"));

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
