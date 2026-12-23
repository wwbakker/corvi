import { afterAll, expect, test, setSystemTime } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Change } from "@corvi/changes/record";
import { stateDir } from "@corvi/configuration/node";
import { standInContainerRuntime } from "@corvi/test-support/container-runtime";
import { HARNESS_PROGRAMS } from "@corvi/test-support/server";
import { builtinContainerProfilesDir } from "@corvi/workers/node/containers";
import { LOCAL_WORKER } from "@corvi/contracts/runners";
import {
  announceApiAddress,
  closeLocalWorker,
  restartLocalWorker,
  workerClient,
} from "@corvi/terminals/node/workers";
import { configPath, reloadConfigSync } from "../src/workspace/server/index.ts";
import { HARNESSES } from "../src/harnesses/registry.ts";
import { changeDir, readChange } from "../src/change/server/index.ts";
import { runScriptFor, setUpAgentEnvironment } from "../src/scripts-and-prompts/server/run.ts";
import { removeOldImages } from "../src/terminals/server/imageCleanup.ts";
import { builtImages, removeImage } from "../src/terminals/server/images.ts";
import { writeChange } from "../src/change/server/store.ts";
import { changeOwner } from "../src/terminals/server/owner.ts";
import { PlacementRefused } from "../src/terminals/server/placing.ts";
import { workerInfos } from "../src/terminals/server/workerInfos.ts";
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
  "PATH",
  "CORVI_ROOT",
  "CORVI_ARCHIVE_ROOT",
  "CORVI_CONFIG",
);
const tmp = await useOwnChangeRoot("container-window");
const cache = join(tmp, "cache");
await mkdir(cache, { recursive: true });
// The profiles are files of the workspace; the values of their variables are in the settings.
const config = await useOwnConfig("container-window-config", {
  containerVariables: { REGISTRY_TOKEN: "not-in-the-arguments" },
});
const profiles = join(config, "workspaces", "default", "containers");
await mkdir(profiles, { recursive: true });
await writeFile(
  join(profiles, "node.container.md"),
  `---\nlabel: Node\nimage: example/node:24\nenv: [REGISTRY_TOKEN, UNSET_TOKEN]\nports: [3000]\nmounts: [{ source: ${JSON.stringify(cache)}, target: /cache, readOnly: true }]\n---\n`,
);
await writeFile(
  join(profiles, "bun.container.md"),
  `---\nlabel: Bun\n---\nFROM oven/bun:1\nRUN echo built\n`,
);
await writeFile(
  join(profiles, "off.container.md"),
  `---\nlabel: Off\nimage: example/off\nenabled: false\n---\n`,
);
const log = join(tmp, "runtime.log");
process.env.CORVI_HOST_RUNTIME = "node";
process.env.CORVI_CONTAINER_RUNTIME = FAKE_RUNTIME;
process.env.FAKE_RUNTIME_LOG = log;
// The agent programs a container's image gets the version of: stand-ins, never this machine's own.
const agents = join(tmp, "agents");
await mkdir(agents, { recursive: true });
const installAgent = (program: string, version: string): Promise<void> =>
  writeFile(join(agents, program), `#!/bin/sh\necho "${program} v${version}"\n`, { mode: 0o755 });
for (const program of HARNESS_PROGRAMS) await installAgent(program, "1.0.0");
process.env.PATH = `${agents}:${process.env.PATH ?? ""}`;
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

/** The last container this change's windows ran, by the stand-in's log: a change's own, as every
 * test shares the log and a late run of another test's would otherwise read as this one's. */
const lastRun = async (change: string): Promise<string> =>
  (await readFile(log, "utf8"))
    .split("\n")
    .filter((line) => line.startsWith("run ") && new RegExp(`/changes/${change}[/: ]`).test(line))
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
  // The placement names the file it was placed with, by its key.
  expect(window).toMatchObject({
    worker: "local",
    backend: "container",
    container: "workspace:containers/node",
  });

  const run = await lastRun(id);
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
  // A profile's variable goes by name: its value is in no argument list. One the settings give no
  // value is not set at all.
  expect(run).toContain("--env REGISTRY_TOKEN ");
  expect(run).not.toContain("not-in-the-arguments");
  expect(run).not.toContain("UNSET_TOKEN");
  // Never the worker's own PATH: the image's is the base inside.
  expect(run).not.toMatch(/--env PATH[= ]/);

  // Inside: the change, the API through the session's socket, and the profile's variable.
  const said = await output(
    window.activePane,
    'echo "dir=$CORVI_CHANGE_DIR url=$CORVI_URL token=$REGISTRY_TOKEN end"\n',
    // Not the command itself, which the terminal echoes as it is typed.
    /token=[^$\s]+ end/,
  );
  expect(said).toContain(`dir=${dir} `);
  expect(said).toContain(`url=unix:${join(session, "api.sock")} `);
  expect(said).toContain("token=not-in-the-arguments ");
  // The command line is put in front of the image's own PATH, from the mounted checkout.
  expect(run).toMatch(/ corvi-session \S+\/apps\/cli-and-mcp\/bin /);

  // The page is told where the window runs, and a split runs beside it.
  const [presented] = await listWindowsAsync(changeOwner(id));
  expect(presented?.runner).toEqual({
    worker: "local",
    backend: "container",
    container: "workspace:containers/node",
  });
  expect(presented?.unreachable).toBeUndefined();
  await splitPaneAsync(changeOwner(id), window.id, "right");
  expect((await readFile(log, "utf8")).split("\n").filter((line) => line.startsWith("run "))).toHaveLength(2);
});

test("a request names where its own window runs, over the change's word", async () => {
  const { id, dir } = await aChange("ASKED", { runner: { container: "node" } });
  const before = await lastRun(id);
  const onHost = await newWindowAsync(changeOwner(id), dir, undefined, undefined, undefined, {
    backend: "host",
  });
  expect(onHost).toMatchObject({ backend: "host" });
  expect(onHost.container).toBeUndefined();
  expect(await lastRun(id)).toBe(before);
  const [presented] = await listWindowsAsync(changeOwner(id));
  expect(presented?.runner).toBeUndefined();

  // The built-in profile, Corvi's own Containerfile, is what a container with no profile named is
  // built from: its body, in a folder of its own content, with the built-in's folder as the context.
  const plain = await aChange("PLAIN", {});
  await newWindowRunningAsync(changeOwner(plain.id), plain.dir, "true", { runner: { backend: "container" } });
  // Built first, under the pane's own terminal.
  await waitFor("the container's run", async () => (await lastRun(plain.id)) !== "");
  const run = await lastRun(plain.id);
  expect(run).toMatch(/ corvi-environment:[0-9a-f]{16} \/bin\/sh -c /);
  const builds = join(stateDir(), "container-builds");
  const built = /^build --tag corvi-environment:\S+ --file (\S+) (\S+)$/m.exec(await readFile(log, "utf8"));
  expect(built?.[1]).toStartWith(`${builds}/`);
  expect(built?.[2]).toBe(builtinContainerProfilesDir());
  expect(await readFile(built?.[1] ?? "", "utf8")).toStartWith("# What a `container` session runs in");

  // A workspace's profile with a Containerfile as its body is built from that body.
  const bun = await aChange("BUN", { runner: { container: "bun" } });
  const beforeBun = await lastRun(bun.id);
  await newWindowRunningAsync(changeOwner(bun.id), bun.dir, "true", {});
  await waitFor("the bun container's run", async () => (await lastRun(bun.id)) !== beforeBun);
  // The image is tagged by the content, and so is the folder its Containerfile is in.
  const tag = / corvi-environment:([0-9a-f]{16}) /.exec(await lastRun(bun.id))?.[1] ?? "";
  expect(await readFile(join(builds, tag, "Containerfile"), "utf8")).toBe(
    "FROM oven/bun:1\nRUN echo built\n",
  );
});

/** A change whose checkouts are clones holding these `.corvi/` files, each repository's own. */
const aChangeWithRepositories = async (
  id: string,
  runner: Change["runner"],
  repositories: Record<string, Record<string, string>>,
): Promise<{ id: string; dir: string }> => {
  const checkouts = Object.keys(repositories).map((name) => ({
    path: join(tmp, "repos", name),
    location: "new" as const,
    kind: "clone" as const,
    branch: { kind: "change" as const },
  }));
  const made = await aChange(id, { runner, checkouts });
  for (const [name, files] of Object.entries(repositories)) {
    const clone = join(made.dir, name);
    await mkdir(clone, { recursive: true });
    const init = Bun.spawnSync(["git", "init", "--quiet", "-b", id.toLowerCase(), clone]);
    if (init.exitCode !== 0) throw new Error(`git init: ${init.stderr.toString()}`);
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(clone, ".corvi", path, ".."), { recursive: true });
      await writeFile(join(clone, ".corvi", path), text);
    }
  }
  return made;
};

test("a repository's profile runs a change's window, built beside its file, and the rules of its source hold", async () => {
  const built = "---\nlabel: API tools\n---\nFROM node:24\nCOPY setup.sh /\n";
  const { id, dir } = await aChangeWithRepositories(
    "REPO-PROFILE",
    { container: "api-tools" },
    {
      api: {
        "containers/api-tools.container.md": built,
        "containers/setup.sh": "echo set up\n",
        "containers/shared.container.md": "---\nlabel: Shared (api)\nimage: example/api\n---\n",
      },
      web: {
        "containers/shared.container.md": "---\nlabel: Shared (web)\nimage: example/web\n---\n",
        "containers/mounting.container.md": `---\nlabel: Mounting\nimage: example/m\nmounts: [{ source: ${JSON.stringify(cache)} }]\n---\n`,
      },
    },
  );
  const before = await lastRun(id);
  await newWindowAsync(changeOwner(id), dir);
  await waitFor("the repository profile's run", async () => (await lastRun(id)) !== before);
  const [presented] = await listWindowsAsync(changeOwner(id));
  expect(presented?.runner?.container).toBe("repository:api:containers/api-tools");
  // The image is the body's and what it copies, which is read from the folder the file is in.
  const folder = join(dir, "api", ".corvi", "containers");
  const buildOfTag = async (): Promise<{ tag: string; text: string; context: string }> => {
    const tag = / corvi-environment:([0-9a-f]{16}) /.exec(await lastRun(id))?.[1] ?? "";
    const build = new RegExp(`^build --tag corvi-environment:${tag} --file (\\S+) (\\S+)$`, "m").exec(
      await readFile(log, "utf8"),
    );
    return { tag, text: await readFile(build?.[1] ?? "", "utf8"), context: build?.[2] ?? "" };
  };
  const first = await buildOfTag();
  expect(first.context).toBe(folder);
  expect(first.text).toMatch(/^FROM node:24\nCOPY setup.sh \/\n# context: [0-9a-f]{16}\n$/);

  // A file it copies, changed, is another image, built again; a neighbouring profile is not.
  const again = async (): Promise<string> => {
    const last = await lastRun(id);
    await newWindowAsync(changeOwner(id), dir);
    await waitFor("the next window's run", async () => (await lastRun(id)) !== last);
    return (await buildOfTag()).tag;
  };
  await writeFile(
    join(folder, "shared.container.md"),
    "---\nlabel: Shared (api), renamed\nimage: example/api\n---\n",
  );
  expect(await again()).toBe(first.tag);
  await writeFile(join(folder, "setup.sh"), "echo set up again\n");
  const rebuilt = await again();
  expect(rebuilt).not.toBe(first.tag);
  expect((await buildOfTag()).context).toBe(folder);

  // The image of the old text is built by no profile now; the new one is the repository file's.
  const { images } = await runEffect(builtImages());
  const byTag = new Map(images.map((image) => [image.tag, image]));
  expect(byTag.get(`corvi-environment:${first.tag}`)?.profiles).toEqual([]);
  expect(byTag.get(`corvi-environment:${rebuilt}`)?.profiles).toEqual([
    { key: "repository:api:containers/api-tools", label: "API tools" },
  ]);
  // A week after it was last of use the old one goes, with its folder; the one a profile builds stays.
  await runEffect(removeOldImages);
  expect(existsSync(join(stateDir(), "container-builds", first.tag))).toBe(true);
  setSystemTime(new Date(Date.now() + 8 * 24 * 60 * 60 * 1000));
  try {
    await runEffect(removeOldImages);
  } finally {
    setSystemTime();
  }
  expect(existsSync(join(stateDir(), "container-builds", first.tag))).toBe(false);
  expect(existsSync(join(stateDir(), "container-builds", rebuilt))).toBe(true);
  // Asked to start a worker that runs, the answer is the same list.
  const started = await runEffect(builtImages({ start: true }));
  expect(started.stopped).toBeUndefined();
  const after = new Set(started.images.map((image) => image.tag));
  expect(after.has(`corvi-environment:${first.tag}`)).toBe(false);
  expect(after.has(`corvi-environment:${rebuilt}`)).toBe(true);

  // A name two repositories both have is refused, by name, until the target says which.
  const refusal = async (container: string): Promise<unknown> => {
    const other = await aChangeWithRepositories(
      `REPO-${container.toUpperCase().replace(/\W/g, "-")}`,
      { container },
      {
        api: { "containers/shared.container.md": "---\nlabel: Shared (api)\nimage: example/api\n---\n" },
        web: {
          "containers/shared.container.md": "---\nlabel: Shared (web)\nimage: example/web\n---\n",
          "containers/mounting.container.md": `---\nlabel: Mounting\nimage: example/m\nmounts: [{ source: ${JSON.stringify(cache)} }]\n---\n`,
        },
      },
    );
    return newWindowAsync(changeOwner(other.id), other.dir).catch((error: unknown) => error);
  };
  const ambiguous = (await refusal("shared")) as PlacementRefused;
  expect(ambiguous.refusal?.reason).toBe("UnknownContainerProfile");
  expect(ambiguous.message).toContain("repository:api:");
  expect(ambiguous.message).toContain("repository:web:");
  // A repository's file may not mount anything of the machine: it is no profile to run in.
  const mounting = (await refusal("mounting")) as PlacementRefused;
  expect(mounting.refusal?.reason).toBe("UnknownContainerProfile");
  expect(mounting.message).toContain("cannot mount anything of the machine");
});

test("a repository's script runs in its own repository's profile of the name it gives", async () => {
  const profile = (which: string): string => `---\nlabel: Node (${which})\nimage: example/${which}\n---\n`;
  const { id } = await aChangeWithRepositories(
    "REPO-SCRIPT",
    {},
    {
      api: {
        "containers/node.container.md": profile("api"),
        "scripts/in-node.script.md":
          "---\nlabel: In node\ntarget: new\nkeepOpen: true\ncontainer: node\n---\ntrue\n",
        "scripts/in-rust.script.md": "---\nlabel: In rust\ntarget: new\ncontainer: rust\n---\ntrue\n",
      },
      web: {
        "containers/node.container.md": profile("web"),
        "containers/rust.container.md": profile("rust"),
      },
    },
  );
  const change = await runEffect(readChange(id));
  if (change === null) throw new Error("the change was not written");
  // From the change, `node` is two files; from the api script, its own repository's.
  await runEffect(runScriptFor(change, "repository:api:scripts/in-node"));
  await waitFor("the script's run", async () => (await lastRun(id)) !== "");
  expect(await lastRun(id)).toContain(" example/api ");
  const [presented] = await listWindowsAsync(changeOwner(id));
  expect(presented?.runner?.container).toBe("repository:api:containers/node");
  // A name only another checkout has is no profile of the api's: refused, never run in web's.
  const refused = await runEffect(runScriptFor(change, "repository:api:scripts/in-rust")).catch(
    (error: unknown) => error,
  );
  expect(String((refused as { message?: string }).message)).toContain('no container profile "rust"');
  expect(await listWindowsAsync(changeOwner(id))).toHaveLength(1);
  // Asked to run on the host instead, the script's own word is not what runs: it is not refused.
  const onHost = await runEffect(
    runScriptFor(change, "repository:api:scripts/in-rust", undefined, { backend: "host" }),
  );
  expect(onHost).toBeDefined();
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

  // What the target says is checked before the profile it names: a contradiction, and a checkout
  // no container can have, are refused as themselves.
  const both = await aChange("BOTH", { runner: { backend: "host", container: "typo" } });
  const contradictory = await newWindowAsync(changeOwner(both.id), both.dir).catch((error: unknown) => error);
  expect((contradictory as PlacementRefused).refusal?.reason).toBe("ContradictoryTarget");
  const tiedTypo = await aChange("TIED-TYPO", {
    checkouts: [{ path: "/repos/app", location: "new", branch: { kind: "change" } }] as Change["checkouts"],
    runner: { container: "typo" },
  });
  const tiedFirst = await newWindowAsync(changeOwner(tiedTypo.id), tiedTypo.dir).catch(
    (error: unknown) => error,
  );
  expect((tiedFirst as PlacementRefused).refusal?.reason).toBe("CheckoutIncompatibleWithRunner");

  const unknown = await aChange("UNKNOWN", { runner: { container: "rust" } });
  const noProfile = await newWindowAsync(changeOwner(unknown.id), unknown.dir).catch(
    (error: unknown) => error,
  );
  expect((noProfile as PlacementRefused).refusal?.reason).toBe("UnknownContainerProfile");
  expect((noProfile as PlacementRefused).message).toBe('cannot run this there: no container profile "rust"');

  // A file turned off is named, and is no profile to run in.
  const off = await aChange("OFF", { runner: { container: "off" } });
  const turnedOff = await newWindowAsync(changeOwner(off.id), off.dir).catch((error: unknown) => error);
  expect((turnedOff as PlacementRefused).refusal).toEqual({
    reason: "UnknownContainerProfile",
    message: "the container profile workspace:containers/off is turned off (enabled: false)",
  });
  expect(await listWindowsAsync(changeOwner(off.id))).toEqual([]);

  const elsewhere = await aChange("ELSEWHERE", { runner: { pool: "nas" } });
  const noWorker = await newWindowAsync(changeOwner(elsewhere.id), elsewhere.dir).catch(
    (error: unknown) => error,
  );
  expect((noWorker as PlacementRefused).refusal?.reason).toBe("NoMatchingWorker");
});

test("the built-in profile's image has this machine's agent programs, and follows an upgrade", async () => {
  const { id, dir } = await aChange("AGENTS-IN-IT", { runner: { container: "default" } });
  const built = async (): Promise<{ tag: string; versions: Record<string, string> }> => {
    const last = await lastRun(id);
    await newWindowAsync(changeOwner(id), dir);
    await waitFor("the window's run", async () => (await lastRun(id)) !== last);
    const tag = / corvi-environment:([0-9a-f]{16}) /.exec(await lastRun(id))?.[1] ?? "";
    const text = await readFile(join(stateDir(), "container-builds", tag, "Containerfile"), "utf8");
    const lines = [...text.matchAll(/^ARG CORVI_(\w+)_VERSION(.*)$/gm)];
    return { tag, versions: Object.fromEntries(lines.map(([, name = "", value = ""]) => [name, value])) };
  };
  const first = await built();
  // Every harness has its line in the built-in: one added to the registry needs one there.
  expect(first.versions).toEqual(
    Object.fromEntries(HARNESSES.all.map((harness) => [harness.id.toUpperCase(), "=1.0.0"])),
  );
  // One a container was made from stays.
  const tagged = `corvi-environment:${first.tag}`;
  await writeFile(`${log}.used`, `${tagged}\n`);
  await expect(runEffect(removeImage(tagged))).rejects.toThrow("close its sessions first");
  await rm(`${log}.used`);

  // Removed though the profile builds it, it is built again without the runtime's cache: that is how
  // a program that could not be installed is tried again. Once the image is there, a
  // later build of it uses the cache.
  expect(await runEffect(removeImage(tagged))).toEqual({ removed: [tagged], failed: [] });
  await expect(runEffect(removeImage(tagged))).rejects.toThrow("There is no built image");
  expect((await built()).tag).toBe(first.tag);
  expect((await built()).tag).toBe(first.tag);
  await rm(`${log}.built`);
  expect((await built()).tag).toBe(first.tag);
  const builds = (await readFile(log, "utf8")).split("\n").filter((line) => line.startsWith("build "));
  expect(builds.filter((line) => line.includes(tagged)).map((line) => line.includes("--no-cache"))).toEqual([
    false,
    true,
    false,
  ]);
  await installAgent("claude", "1.1.0");
  const upgraded = await built();
  expect(upgraded.versions).toEqual({ ...first.versions, CLAUDE: "=1.1.0" });
  expect(upgraded.tag).not.toBe(first.tag);

  // The page knows the image of the versions there are now, and that nothing builds the old one.
  const { images } = await runEffect(builtImages());
  const builders = (tag: string): unknown =>
    images.find((image) => image.tag === `corvi-environment:${tag}`)?.profiles;
  expect(builders(upgraded.tag)).toMatchObject([{ key: "builtin:default" }]);
  expect(builders(first.tag)).toEqual([]);

  // One turned off is left out, here in the workspace alone; no workspace then builds the image
  // that has it.
  const settings = await readFile(configPath(), "utf8");
  const useSettings = async (text: string): Promise<void> => {
    await writeFile(configPath(), text);
    reloadConfigSync();
  };
  await useSettings(
    JSON.stringify({
      ...(JSON.parse(settings) as object),
      workspaces: [{ id: "default", name: "Default", settings: { disabledHarnesses: ["claude"] } }],
    }),
  );
  try {
    const without = await built();
    expect(without.versions).toEqual({ ...first.versions, CLAUDE: "=" });
    const now = new Map((await runEffect(builtImages())).images.map((image) => [image.tag, image.profiles]));
    expect(now.get(`corvi-environment:${without.tag}`)).toMatchObject([{ key: "builtin:default" }]);
    expect(now.get(`corvi-environment:${upgraded.tag}`)).toEqual([]);
  } finally {
    await useSettings(settings);
  }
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
    const run = await lastRun(id);
    // The base is there, read and write: a login and a session written inside are on this machine.
    expect(run).toContain(`--volume ${base}:${base} `);
    // Where the pane was pointed is still what the program is told.
    await waitFor("the pane to say where it was pointed", async () => (await said("pi-pointed")) !== "");
    expect((await said("pi-pointed")).trim()).toBe(generated);

    // A pane that points nowhere of its own is told where the machine's state is.
    await newWindowRunningAsync(changeOwner(id), dir, say("pi-plain"), {});
    expect(await lastRun(id)).toContain(`--volume ${base}:${base} `);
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
    expect(await lastRun(contained.id)).toContain("example/node:24");
    expect(JSON.parse(await readFile(join(contained.dir, "environments.json"), "utf8"))).toEqual({
      setUp: ["local/container:workspace:containers/node"],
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
