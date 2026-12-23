import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { AddableMachinesDto, MachinesResponseDto } from "@corvi/contracts/machines";
import type { TerminalWindowDto } from "@corvi/contracts/api";
import type { PoolStatusDto } from "@corvi/contracts/pools";
import type { RunResultDto } from "@corvi/contracts/scripts-and-prompts";
import { withHarnessStandIns } from "@corvi/test-support/server";
import { ensureHost } from "@corvi/workers/node/host-client";
import { hostBuildId } from "@corvi/workers/node/host-identity";
import {
  checkoutsOf,
  runSh,
  startTestServer,
  stopTestServer,
  testTempDir,
  waitFor,
} from "../../../apps/server/test/helpers.ts";

/**
 * Adding a machine, from the one click or the one command to a session there. Two servers on one
 * machine, each with directories of its own, and a stand-in for the service manager that starts what the
 * unit says: the unit is the product's, and so is the program it runs.
 */
type Corvi = {
  readonly tmp: string;
  readonly url: string;
  readonly server: ReturnType<typeof Bun.spawn>;
  readonly env: Record<string, string>;
};
let desk: Corvi;
let mbp: Corvi;

/** `systemctl --user`, as far as the product asks: a restart starts what the unit's `ExecStart` says, a
 * stop ends it. `calls` is what was asked of it. */
const SYSTEMCTL = `#!/bin/sh
state="$XDG_STATE_HOME/systemctl"
mkdir -p "$state"
shift
echo "$*" >> "$state/calls"
for name in "$@"; do :; done
end() { [ -f "$state/pid" ] && kill "$(cat "$state/pid")" 2>/dev/null; rm -f "$state/pid"; }
case "$1" in
  enable) [ -f "$state/broken" ] && { echo "no such bus" >&2; exit 1; } ;;
  restart)
    end
    line=$(sed -n 's/^ExecStart=//p' "$XDG_CONFIG_HOME/systemd/user/$name")
    eval "exec $line" > "$state/log" 2>&1 &
    echo $! > "$state/pid" ;;
  disable) [ "$2" = "--now" ] && end ;;
esac
exit 0
`;

const start = async (name: string): Promise<Corvi> => {
  const tmp = await realpath(await testTempDir(`add-machine-${name}`));
  const bin = join(tmp, "bin");
  await mkdir(bin);
  await mkdir(join(tmp, "home"));
  await writeFile(join(bin, "systemctl"), SYSTEMCTL);
  await chmod(join(bin, "systemctl"), 0o755);
  const env = {
    HOME: join(tmp, "home"),
    XDG_CONFIG_HOME: join(tmp, "xdg-config"),
    XDG_STATE_HOME: join(tmp, "state"),
    PATH: `${bin}:${withHarnessStandIns(tmp, process.env.PATH ?? "")}`,
  };
  const { server, url } = await startTestServer(tmp, { env });
  return { tmp, url, server, env };
};

const call = async <T>(corvi: Corvi, method: string, path: string, body?: unknown): Promise<T> => {
  const response = await fetch(`${corvi.url}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const said = (await response.json()) as T;
  if (!response.ok) throw new Error((said as { error?: string }).error ?? String(response.status));
  return said;
};
const machinesOf = async (corvi: Corvi): Promise<MachinesResponseDto["machines"]> =>
  (await call<MachinesResponseDto>(corvi, "GET", "/api/machines")).machines;
const added = async (): Promise<MachinesResponseDto["machines"][number] | undefined> =>
  (await machinesOf(desk)).find((machine) => !machine.local);
const units = async (): Promise<string[]> =>
  readdir(join(mbp.env.XDG_CONFIG_HOME ?? "", "systemd", "user")).catch(() => []);
const pairing = (): string => join(mbp.tmp, "state", "corvi-worker", "worker.json");
const addressed = (path: string): string => `${path}?address=${encodeURIComponent(desk.url)}`;

/** A change with one clone. */
const aChange = async (corvi: Corvi, id: string): Promise<void> => {
  const repo = join(corvi.tmp, "repo");
  await runSh(["git", "init", "-b", "main", repo]);
  await runSh(
    ["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "one"],
    repo,
  );
  await call(corvi, "POST", "/api/changes", {
    id,
    checkouts: checkoutsOf([repo]).map((spec) => ({ ...spec, kind: "clone" })),
  });
};

/** The service manager here is systemd's: a Mac's, launchd, is told apart by the platform. */
const linux = process.platform === "linux";

beforeAll(async () => {
  if (!linux) return;
  [desk, mbp] = await Promise.all([start("desk"), start("mbp")]);
  // The desk has the laptop's Corvi linked, as a workspace.
  const { code } = await call<{ code: string }>(mbp, "POST", "/api/devices/pairing-codes", {});
  const { token } = await call<{ token: string }>(desk, "POST", "/api/workspaces/pair-remote", {
    url: mbp.url,
    code,
  });
  const { file } = await call<{ file: Record<string, unknown> }>(desk, "GET", "/api/settings");
  await call(desk, "PUT", "/api/settings", {
    ...file,
    workspaces: [
      { id: "default", name: "Home" },
      { id: "far", name: "Far", remote: { url: mbp.url, token, workspace: "default" } },
    ],
  });
}, 60_000);

afterAll(async () => {
  if (!linux || mbp === undefined) return;
  await call(mbp, "DELETE", "/api/worker-service").catch(() => undefined);
  const socket = join(mbp.tmp, "state", "corvi-worker", "host.sock");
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
  for (const corvi of [desk, mbp]) {
    await stopTestServer(corvi?.server, corvi?.tmp);
    if (corvi !== undefined) await rm(corvi.tmp, { recursive: true, force: true });
  }
}, 60_000);

test.skipIf(!linux)(
  "a machine whose service cannot be started is as it was before, and can be tried again",
  async () => {
    const broken = join(mbp.tmp, "state", "systemctl", "broken");
    await mkdir(dirname(broken), { recursive: true });
    await writeFile(broken, "");
    const add = { linked: "far", workspaces: ["default"], address: desk.url };
    await expect(call(desk, "POST", "/api/machines/linked", add)).rejects.toThrow(
      /could not be started .*no such bus/,
    );
    expect(existsSync(pairing())).toBe(false);
    expect(await units()).toEqual([]);
    expect(await added()).toBeUndefined();
    const { linked } = await call<AddableMachinesDto>(desk, "GET", addressed("/api/machines/addable"));
    expect(linked[0]).toMatchObject({ added: false });
    expect(linked[0]?.problem).toBeUndefined();
    await rm(broken);
  },
  60_000,
);

test.skipIf(!linux)(
  "a linked machine is added in one request, and a terminal opens on it",
  async () => {
    // It has limits of its own, which are a start here.
    await call(mbp, "PUT", "/api/machines/local/pools", { pools: [{ name: "agents", active: 2 }] });
    const before = await call<AddableMachinesDto>(desk, "GET", addressed("/api/machines/addable"));
    expect(before.address).toBe(desk.url);
    expect(before.linked).toMatchObject([{ workspace: "far", url: mbp.url, added: false }]);
    expect(before.linked[0]?.problem).toBeUndefined();

    await call(desk, "POST", "/api/machines/linked", {
      linked: "far",
      workspaces: ["default"],
      address: desk.url,
    });
    await waitFor("the machine to connect", async () => (await added())?.connected === true, 30_000);
    await waitFor(
      "its pools to be the ones it has there",
      async () => (await added())?.pools[0]?.name === "agents",
      30_000,
    );
    const machine = await added();
    expect(machine?.pools).toMatchObject([{ name: "agents", activeLimit: 2, workspaces: ["default"] }]);
    // Each says so: the desk that it has the machine, and the laptop whom it runs sessions for.
    const after = await call<AddableMachinesDto>(desk, "GET", addressed("/api/machines/addable"));
    expect(after.linked).toMatchObject([{ added: true }]);
    expect((await call<MachinesResponseDto>(mbp, "GET", "/api/machines")).worksFor).toBe(desk.url);

    const [unit = ""] = await units();
    const text = await readFile(join(mbp.env.XDG_CONFIG_HOME ?? "", "systemd", "user", unit), "utf8");
    expect(text).toContain("Restart=on-failure");
    expect(text).toContain(`"--state" "${join(mbp.tmp, "state", "corvi-worker")}"`);
    expect(text).toContain(join(mbp.tmp, "bin"));

    await aChange(desk, "PROJ-FAR");
    const windows = await call<TerminalWindowDto[]>(desk, "POST", "/api/changes/PROJ-FAR/terminal/windows", {
      action: "new",
      runner: { pool: `${machine?.id}/agents` },
    });
    expect(windows[0]?.runner).toMatchObject({ worker: machine?.id, machine: machine?.name });
  },
  90_000,
);

test.skipIf(!linux)(
  "the machine's pools are the same on both Corvis, and so is what is held in them",
  async () => {
    const poolThere = async (): Promise<PoolStatusDto | undefined> =>
      (await machinesOf(mbp)).find((machine) => machine.local)?.pools[0];
    // Changed on the desk, it is changed on the laptop.
    const id = (await added())?.id;
    await call(desk, "PUT", `/api/machines/${id}/pools`, { pools: [{ name: "agents", active: 1 }] });
    await waitFor("the limit to be there", async () => (await poolThere())?.activeLimit === 1, 30_000);

    // The laptop's own script holds the one place, so what the desk asks for there waits.
    for (const corvi of [desk, mbp]) {
      const { path } = await call<{ path: string }>(corvi, "GET", "/api/settings");
      const scripts = join(dirname(path), "workspaces", "default", "scripts");
      await mkdir(scripts, { recursive: true });
      await writeFile(join(scripts, "long.script.md"), "---\nlabel: long\ntarget: new\n---\nsleep 600\n");
    }
    await aChange(mbp, "PROJ-OWN");
    const ask = (corvi: Corvi, change: string, runner: object): Promise<RunResultDto> =>
      call(corvi, "POST", `/api/changes/${change}/scripts`, {
        key: "workspace:scripts/long",
        queue: true,
        runner,
      });
    expect((await ask(mbp, "PROJ-OWN", {})).started).toBe(true);
    expect(await ask(desk, "PROJ-FAR", { pool: id })).toMatchObject({ started: false });
    expect((await added())?.pools[0]).toMatchObject({ active: 1, elsewhere: { active: 1 } });

    // It ends there, and the desk's starts.
    for (const window of (await call<Record<string, TerminalWindowDto[]>>(mbp, "GET", "/api/terminals"))[
      "PROJ-OWN"
    ] ?? [])
      await call(mbp, "POST", "/api/changes/PROJ-OWN/terminal/windows", {
        action: "close",
        window: window.id,
      });
    await waitFor(
      "the desk's to run",
      async () => ((await added())?.pools[0]?.sessions ?? []).some((session) => session.kind === "run"),
      60_000,
    );
    // The laptop counts it as another's.
    await waitFor("the laptop to know", async () => (await poolThere())?.elsewhere?.active === 1, 30_000);
  },
  90_000,
);

test.skipIf(!linux)(
  "a machine's Corvi that was updated starts the service again, once, and its sessions live on",
  async () => {
    const running = join(mbp.tmp, "state", "corvi-worker", "running.json");
    const current = await readFile(running, "utf8");
    const restarts = async (): Promise<number> =>
      (await readFile(join(mbp.tmp, "state", "systemctl", "calls"), "utf8"))
        .split("\n")
        .filter((call) => call.startsWith("restart")).length;
    const sessions = async (): Promise<string[]> =>
      ((await added())?.pools[0]?.sessions ?? []).map(({ id }) => id).sort();
    const startAgain = async (): Promise<void> => {
      mbp.server.kill();
      await mbp.server.exited;
      mbp = { ...mbp, ...(await startTestServer(mbp.tmp, { env: mbp.env })) };
    };
    const before = { restarts: await restarts(), sessions: await sessions() };
    expect(before.sessions).not.toEqual([]);

    // As it was before an update that changed nothing but the terminal host it starts.
    const { program, build } = JSON.parse(current) as { program: string; build: string };
    expect(build).toEndWith(hostBuildId());
    await writeFile(running, JSON.stringify({ program, build: build.replace(hostBuildId(), "older") }));
    await startAgain();
    await waitFor(
      "the program of now to run",
      async () => (await readFile(running, "utf8")) === current,
      30_000,
    );
    await waitFor("the machine to be back", async () => (await added())?.connected === true, 30_000);
    expect(await restarts()).toBe(before.restarts + 1);
    await waitFor("its sessions to be listed", async () => (await sessions()).length > 0, 30_000);
    expect(await sessions()).toEqual(before.sessions);

    // The same program, and another checkout's, are left alone.
    await startAgain();
    const others = JSON.stringify({ program: "/elsewhere/main.ts", build: "older" });
    await writeFile(running, others);
    await startAgain();
    expect(await readFile(running, "utf8")).toBe(others);
    expect(await restarts()).toBe(before.restarts + 1);
    await writeFile(running, current);
  },
  90_000,
);

test.skipIf(!linux)(
  "a machine that serves one Corvi is not taken by another, and a wrong code changes nothing",
  async () => {
    const kept = await readFile(pairing(), "utf8");
    expect(
      call(mbp, "POST", "/api/worker-service", { url: "http://127.0.0.1:9", code: "AAAA-AAAA" }),
    ).rejects.toThrow(/already runs sessions for/);
    expect(call(mbp, "POST", "/api/worker-service", { url: desk.url, code: "AAAA-AAAA" })).rejects.toThrow(
      /pairing failed/,
    );
    expect(await readFile(pairing(), "utf8")).toBe(kept);
    expect((await added())?.connected).toBe(true);
  },
  60_000,
);

test.skipIf(!linux)(
  "a machine that is removed cleans up after itself",
  async () => {
    const id = (await added())?.id;
    await call(desk, "DELETE", `/api/devices/${id}`);
    await waitFor(
      "its pairing and its service to go",
      async () => !existsSync(pairing()) && (await units()).length === 0,
      30_000,
    );
    expect(await added()).toBeUndefined();
    expect((await call<MachinesResponseDto>(mbp, "GET", "/api/machines")).worksFor).toBeUndefined();
    // Nothing names it any more: a machine added later does not come back with its limits.
    const { file } = await call<{ file: { machines?: Record<string, unknown> } }>(
      desk,
      "GET",
      "/api/settings",
    );
    expect(Object.keys(file.machines ?? {})).not.toContain(id);
  },
  60_000,
);

test.skipIf(!linux)(
  "any other machine is added with the command, and leaves with another",
  async () => {
    const { command } = await call<{ command: string }>(desk, "POST", "/api/machines/command", {
      workspaces: ["default"],
      address: desk.url,
    });
    const [program, ...args] = command.split(" ");
    expect([program, ...args.slice(0, 3)]).toEqual(["corvi", "machine", "join", desk.url]);
    const cli = (...words: string[]): ReturnType<typeof Bun.spawnSync> =>
      Bun.spawnSync([join(process.cwd(), "apps/cli-and-mcp/bin/corvi"), ...words], {
        env: { ...process.env, ...mbp.env },
      });
    const joined = cli(...args);
    expect(joined.stderr?.toString()).toBe("");
    expect(joined.exitCode).toBe(0);
    await waitFor("the machine to connect", async () => (await added())?.connected === true, 30_000);
    expect((await added())?.pools[0]?.workspaces).toEqual(["default"]);

    // Without a code it is started again as this shell would, and stays the machine it is.
    const [before, paired] = [await added(), await readFile(pairing(), "utf8")];
    expect(cli("machine", "join").exitCode).toBe(0);
    expect(await readFile(pairing(), "utf8")).toBe(paired);
    await waitFor("the machine to be back", async () => (await added())?.connected === true, 30_000);
    expect((await machinesOf(desk)).filter((machine) => !machine.local).map(({ id }) => id)).toEqual([
      before!.id,
    ]);

    // A code is good for one machine.
    expect(cli("machine", "leave").exitCode).toBe(0);
    expect(existsSync(pairing())).toBe(false);
    expect(await units()).toEqual([]);
    await waitFor("the machine to be gone", async () => (await added())?.connected === false, 30_000);
    const again = cli(...args);
    expect(again.exitCode).not.toBe(0);
    expect(again.stderr?.toString()).toContain("pairing failed");
  },
  90_000,
);
