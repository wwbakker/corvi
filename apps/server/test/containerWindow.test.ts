import { afterAll, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Change } from "@corvi/changes/record";
import { stateDir } from "@corvi/configuration/node";
import { standInContainerRuntime } from "@corvi/test-support/container-runtime";
import { LOCAL_WORKER } from "@corvi/contracts/runners";
import {
  announceApiAddress,
  closeLocalWorker,
  restartLocalWorker,
  workerClient,
} from "@corvi/terminals/node/workers";
import { changeDir, readChange } from "../src/change/server/index.ts";
import { setUpAgentEnvironment } from "../src/scripts-and-prompts/server/run.ts";
import { writeChange } from "../src/change/server/store.ts";
import { changeOwner } from "../src/terminals/server/owner.ts";
import { PlacementRefused, workerInfos } from "../src/terminals/server/placing.ts";
import { listWindowsAsync } from "../src/terminals/server/window-reads.ts";
import {
  newWindowAsync,
  newWindowRunningAsync,
  splitPaneAsync,
  stopHostTerminals,
} from "../src/terminals/server/windows.ts";
import { rememberEnv, runEffect, useOwnChangeRoot, useOwnConfig, waitFor } from "./helpers.ts";

/**
 * A change's windows in a container, through the server's own opening path and a real worker. The
 * runtime is the worker tests' stand-in, which writes down what it is asked and runs the command on
 * this machine: what is checked here is what a runtime is told (the mounts, the image, the
 * variables), and that a window which cannot run where it was asked is not opened anywhere.
 */
const FAKE_RUNTIME = standInContainerRuntime();

const restoreEnv = rememberEnv(
  "CORVI_HOST_RUNTIME",
  "CORVI_CONTAINER_RUNTIME",
  "FAKE_RUNTIME_LOG",
  "CORVI_ROOT",
  "CORVI_ARCHIVE_ROOT",
  "CORVI_CONFIG",
);
const tmp = await useOwnChangeRoot("container-window");
const cache = join(tmp, "cache");
await mkdir(cache, { recursive: true });
const config = await useOwnConfig("container-window-config", {
  containers: {
    node: {
      image: "example/node:24",
      env: { REGISTRY_TOKEN: "not-in-the-arguments" },
      ports: [3000],
      mounts: [{ source: cache, target: "/cache", readOnly: true }],
    },
  },
});
const log = join(tmp, "runtime.log");
process.env.CORVI_HOST_RUNTIME = "node";
process.env.CORVI_CONTAINER_RUNTIME = FAKE_RUNTIME;
process.env.FAKE_RUNTIME_LOG = log;
// Whatever worker an earlier file left is another environment's: this file's finds the stand-in.
await restartLocalWorker();
await announceApiAddress("127.0.0.1:9");

const opened: string[] = [];
const aChange = async (id: string, patch: Partial<Change>): Promise<{ id: string; dir: string }> => {
  const change = {
    id,
    branch: id.toLowerCase(),
    createdAt: "2026-01-01T00:00:00Z",
    checkouts: [],
    ...patch,
  } as Change;
  await runEffect(writeChange(change));
  const dir = changeDir(change);
  await mkdir(dir, { recursive: true });
  opened.push(id);
  return { id, dir };
};

/** The `run` the runtime was last asked for, as its arguments. */
const lastRun = async (): Promise<string> =>
  (await readFile(log, "utf8"))
    .split("\n")
    .filter((line) => line.startsWith("run "))
    .at(-1) ?? "";

const output = async (pane: string, command: string, marker: RegExp): Promise<string> => {
  const client = await workerClient(LOCAL_WORKER);
  let seen = "";
  client.onData(pane, (data) => {
    seen += data.toString();
  });
  await client.write(pane, command);
  await waitFor("the pane's answer", async () => marker.test(seen));
  return seen;
};

afterAll(async () => {
  for (const id of opened) await stopHostTerminals(changeOwner(id));
  await closeLocalWorker();
  await rm(tmp, { recursive: true, force: true });
  restoreEnv();
});

test("the local worker says it has a container backend when a runtime answers", async () => {
  const [local] = await workerInfos({ start: true });
  expect(local).toMatchObject({ id: "local", local: true, connected: true, backends: ["host", "container"] });
  expect(local?.runtime).toBe(FAKE_RUNTIME);
});

test("a change that asks for a container gets its windows in one, with only what was declared", async () => {
  const { id, dir } = await aChange("CONTAINED", { runner: { container: "node" } });
  const window = await newWindowAsync(changeOwner(id), dir);
  expect(window).toMatchObject({ worker: "local", backend: "container", container: "node" });

  const run = await lastRun();
  const home = homedir();
  const session = join(stateDir(), "containers", window.activePane);
  // The change's directory at its own path, read and write; the home is an empty one of the session's.
  expect(run).toContain(`--volume ${dir}:${dir} `);
  expect(run).toContain(`--volume ${join(session, "home")}:${home} `);
  expect(run).not.toContain(`--volume ${home}:`);
  // The session's own directory holds the API socket; the checkout the command line runs from is read only.
  expect(run).toContain(`--volume ${session}:${session} `);
  expect(run).toMatch(/--volume (\S+):\1:ro /);
  // What the profile declares: its mount, its port on the loopback, its image.
  expect(run).toContain(`--volume ${cache}:/cache:ro `);
  expect(run).toContain("--publish 127.0.0.1:3000:3000 ");
  expect(run).toContain(" example/node:24 /bin/sh -c ");
  // A profile's variable goes by name: its value is in no argument list.
  expect(run).toContain("--env REGISTRY_TOKEN ");
  expect(run).not.toContain("not-in-the-arguments");
  // Never the worker's own PATH: the image's is the base inside.
  expect(run).not.toMatch(/--env PATH[= ]/);

  // Inside: the change, the API through the session's socket, and the profile's variable.
  const said = await output(
    window.activePane,
    'echo "dir=$CORVI_CHANGE_DIR url=$CORVI_URL token=$REGISTRY_TOKEN end"\n',
    /token=\S+ end/,
  );
  expect(said).toContain(`dir=${dir} `);
  expect(said).toContain(`url=unix:${join(session, "api.sock")} `);
  expect(said).toContain("token=not-in-the-arguments ");
  // The command line is put in front of the image's own PATH, from the mounted checkout.
  expect(run).toMatch(/ corvi-session \S+\/apps\/cli-and-mcp\/bin /);

  // The page is told where the window runs, and a split runs beside it.
  const [presented] = await listWindowsAsync(changeOwner(id));
  expect(presented?.runner).toEqual({ worker: "local", backend: "container", container: "node" });
  expect(presented?.unreachable).toBeUndefined();
  await splitPaneAsync(changeOwner(id), window.id, "right");
  expect((await readFile(log, "utf8")).split("\n").filter((line) => line.startsWith("run "))).toHaveLength(2);
});

test("a request names where its own window runs, over the change's word", async () => {
  const { id, dir } = await aChange("ASKED", { runner: { container: "node" } });
  const before = await lastRun();
  const onHost = await newWindowAsync(changeOwner(id), dir, undefined, undefined, undefined, {
    backend: "host",
  });
  expect(onHost).toMatchObject({ backend: "host" });
  expect(onHost.container).toBeUndefined();
  expect(await lastRun()).toBe(before);
  const [presented] = await listWindowsAsync(changeOwner(id));
  expect(presented?.runner).toBeUndefined();

  // Corvi's own Containerfile is what a container with no profile named is built from.
  const plain = await aChange("PLAIN", {});
  await newWindowRunningAsync(changeOwner(plain.id), plain.dir, "true", { runner: { backend: "container" } });
  // Built first, under the pane's own terminal.
  await waitFor("the container's run", async () => (await lastRun()) !== before);
  const run = await lastRun();
  expect(run).toMatch(/ corvi-environment:[0-9a-f]{16} \/bin\/sh -c /);
  expect(await readFile(log, "utf8")).toMatch(
    /^build --tag corvi-environment:\S+ --file \S+\/Containerfile /m,
  );
});

test("a window that cannot run where it was asked is refused, and nothing is opened", async () => {
  const tied = await aChange("TIED", {
    checkouts: [{ path: "/repos/app", location: "new", branch: { kind: "change" } }] as Change["checkouts"],
    runner: { backend: "container" },
  });
  const refused = await newWindowAsync(changeOwner(tied.id), tied.dir).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(PlacementRefused);
  expect((refused as PlacementRefused).refusal.reason).toBe("CheckoutIncompatibleWithRunner");
  expect((refused as PlacementRefused).message).toContain("make it a clone");
  expect(await listWindowsAsync(changeOwner(tied.id))).toEqual([]);

  const unknown = await aChange("UNKNOWN", { runner: { container: "rust" } });
  const noProfile = await newWindowAsync(changeOwner(unknown.id), unknown.dir).catch(
    (error: unknown) => error,
  );
  expect((noProfile as PlacementRefused).refusal?.reason).toBe("UnknownContainerProfile");

  const elsewhere = await aChange("ELSEWHERE", { runner: { worker: "nas" } });
  const noWorker = await newWindowAsync(changeOwner(elsewhere.id), elsewhere.dir).catch(
    (error: unknown) => error,
  );
  expect((noWorker as PlacementRefused).refusal?.reason).toBe("NoMatchingWorker");
});

test("the agent programs' own state on this machine is what a container gets of the home", async () => {
  // As pi with a base agent directory of the user's, and a pane pointed at a generated one whose
  // files are links into the base.
  const base = join(tmp, "pi-agent");
  const generated = join(tmp, "pi-generated");
  await mkdir(base, { recursive: true });
  await mkdir(generated, { recursive: true });
  await writeFile(join(base, "auth.json"), "{}");
  const before = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = base;
  try {
    const { id, dir } = await aChange("STATE", { runner: { container: "node" } });
    const said = (file: string): Promise<string> => readFile(join(tmp, file), "utf8").catch(() => "");
    const say = (file: string): string => `echo "$PI_CODING_AGENT_DIR" > ${join(tmp, file)}`;
    await newWindowRunningAsync(changeOwner(id), dir, say("pi-pointed"), {
      env: { PI_CODING_AGENT_DIR: generated },
    });
    const run = await lastRun();
    // The base is there, read and write: a login and a session written inside are on this machine.
    expect(run).toContain(`--volume ${base}:${base} `);
    // Where the pane was pointed is still what the program is told.
    await waitFor("the pane to say where it was pointed", async () => (await said("pi-pointed")) !== "");
    expect((await said("pi-pointed")).trim()).toBe(generated);

    // A pane that points nowhere of its own is told where the machine's state is.
    await newWindowRunningAsync(changeOwner(id), dir, say("pi-plain"), {});
    expect(await lastRun()).toContain(`--volume ${base}:${base} `);
    await waitFor("the plain pane to say where its state is", async () => (await said("pi-plain")) !== "");
    expect((await said("pi-plain")).trim()).toBe(base);
  } finally {
    if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = before;
  }
});

test("a container is set up once before the change's first agent in it, and this machine never here", async () => {
  const scripts = join(config, "workspaces", "default", "scripts");
  await mkdir(scripts, { recursive: true });
  const stamp = join(tmp, "set-up-ran.txt");
  await writeFile(
    join(scripts, "set-up.script.md"),
    `---\nlabel: Set up\ntarget: new\nonCreate: true\n---\necho set-up >> ${stamp}\n`,
  );
  const checkouts = [
    {
      path: join(tmp, "absent-repo"),
      location: "new" as const,
      kind: "clone" as const,
      branch: { kind: "change" as const },
    },
  ];
  try {
    const contained = await aChange("SETUP-CONTAINED", { runner: { container: "node" }, checkouts });
    const change = await runEffect(readChange(contained.id));
    if (change === null) throw new Error("the change was not written");
    expect(await runEffect(setUpAgentEnvironment(change))).toEqual([]);
    await waitFor("the setup script to run", async () =>
      (await readFile(stamp, "utf8").catch(() => "")).includes("set-up"),
    );
    // It ran where the agent will: in the change's container.
    expect(await lastRun()).toContain("example/node:24");
    expect(JSON.parse(await readFile(join(contained.dir, "environments.json"), "utf8"))).toEqual({
      setUp: ["local/container:node"],
    });

    // The next agent finds the environment set up, whatever the worker still remembers.
    const windows = (await listWindowsAsync(changeOwner(contained.id))).length;
    expect(await runEffect(setUpAgentEnvironment(change))).toEqual([]);
    expect((await listWindowsAsync(changeOwner(contained.id))).length).toBe(windows);
    expect((await readFile(stamp, "utf8")).trim()).toBe("set-up");

    // A change on this machine itself was set up when it was made.
    const onHost = await aChange("SETUP-HOST", { checkouts });
    const host = await runEffect(readChange(onHost.id));
    if (host === null) throw new Error("the change was not written");
    expect(await runEffect(setUpAgentEnvironment(host))).toEqual([]);
    expect(await listWindowsAsync(changeOwner(onHost.id))).toHaveLength(0);
  } finally {
    await rm(join(scripts, "set-up.script.md"), { force: true });
  }
}, 40_000);
