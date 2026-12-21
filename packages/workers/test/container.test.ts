import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:http";
import { join } from "node:path";

import { builtinContainerProfilesDir } from "../src/node/containers.ts";
import { BackendUnavailableError, ensureHost, type HostClient } from "../src/node/host-client.ts";
import {
  containerLaunch,
  containerName,
  foregroundOf,
  imageTagOf,
  listEnvironmentImages,
  parseEnvironmentImages,
  runArguments,
  workerLabelOf,
} from "../src/node/host/container.ts";
import { parseRequest } from "../src/protocol.ts";
import { standInContainerRuntime } from "@corvi/test-support/container-runtime";
import { testTempDir } from "@corvi/test-support/temp";
import { until } from "@corvi/test-support/wait";

/**
 * The container backend. What a runtime is asked for is pure, and pinned here argument by
 * argument: it is the whole of what a container is given. The host's own part (a session under
 * the pty, its container removed with it, its API socket) runs a real host against a stand-in
 * runtime (`@corvi/test-support/container-runtime`), since a test run has no runtime of the machine's
 * (`isolateContainers`).
 */

const docker = { program: "docker", kind: "docker" } as const;
const podman = { program: "/usr/bin/podman", kind: "podman" } as const;

const run = {
  runtime: docker,
  name: "corvi-abc-w1-1",
  workerLabel: "abc",
  sessionId: "w1",
  image: "node:24",
  cwd: "/changes/one/repo",
  command: ["/bin/sh", "-lc", "echo hi"],
  user: { uid: 1000, gid: 1000 },
  mounts: [
    { source: "/changes/one", target: "/changes/one" },
    { source: "/state/skills", target: "/state/skills", readOnly: true },
  ],
  ports: [3000],
  variables: { CORVI_CHANGE_ID: "one", HOME: "/state/session", API_KEY: "secret" },
  ownEnvironment: { HOME: "/home/me", PATH: "/usr/bin" },
} as const;

describe("what a container runtime is asked for", () => {
  test("a run names the session, the user, the mounts and the ports, and nothing else of the worker", () => {
    const { args, env } = runArguments(run);
    expect(args).toEqual([
      "run",
      "--rm",
      "--interactive",
      "--tty",
      "--init",
      "--name",
      "corvi-abc-w1-1",
      "--label",
      "corvi.worker=abc",
      "--label",
      "corvi.session=w1",
      "--user",
      "1000:1000",
      "--workdir",
      "/changes/one/repo",
      "--volume",
      "/changes/one:/changes/one",
      "--volume",
      "/state/skills:/state/skills:ro",
      "--publish",
      "127.0.0.1:3000:3000",
      "--env",
      "CORVI_CHANGE_ID",
      // The worker has a HOME of its own, which the runtime's client reads: the session's is said.
      "--env",
      "HOME=/state/session",
      "--env",
      "API_KEY",
      "node:24",
      "/bin/sh",
      "-lc",
      "echo hi",
    ]);
    // A value that is only the session's is in the client's environment, in no argument list.
    expect(args.join(" ")).not.toContain("secret");
    expect(env).toEqual({ HOME: "/home/me", PATH: "/usr/bin", CORVI_CHANGE_ID: "one", API_KEY: "secret" });
    // The worker's home is in no mount: only what the opener named is.
    expect(args.filter((arg) => arg.includes("/home/me"))).toEqual([]);
  });

  test("a variable the worker has too is still passed by name, unless the runtime's client reads it", () => {
    const { args, env } = runArguments({
      ...run,
      variables: { API_KEY: "the-session's", DOCKER_HOST: "unix:///inside.sock" },
      ownEnvironment: {
        ...run.ownEnvironment,
        API_KEY: "the-worker's",
        DOCKER_HOST: "unix:///run/docker.sock",
      },
    });
    expect(args.join(" ")).not.toContain("the-session's");
    expect(args).toContain("API_KEY");
    expect(env.API_KEY).toBe("the-session's");
    // The client keeps what tells it where its daemon is; the session's is said in the arguments.
    expect(env.DOCKER_HOST).toBe("unix:///run/docker.sock");
    expect(args).toContain("DOCKER_HOST=unix:///inside.sock");
  });

  test("rootless podman is told to keep the user's id", () => {
    expect(runArguments({ ...run, runtime: podman }).args).toContain("--userns=keep-id");
    expect(runArguments(run).args).not.toContain("--userns=keep-id");
  });

  test("an image is run as it is, and a Containerfile is built first under a tag of its content", async () => {
    const dir = await testTempDir("containerfile");
    try {
      const { image: _image, mounts, ports, ...rest } = run;
      const input = { ...rest, container: { mounts, ports } };
      const plain = await containerLaunch({ ...input, container: { ...input.container, image: "node:24" } });
      expect(plain.file).toBe("docker");
      expect(plain.args[0]).toBe("run");

      const file = join(dir, "Containerfile");
      writeFileSync(file, "FROM node:24\n");
      const built = await containerLaunch({
        ...input,
        container: { ...input.container, containerfile: file },
      });
      const tag = imageTagOf("FROM node:24\n");
      expect(built.file).toBe("/bin/sh");
      // The script, its name, then: the runtime, the tag, the file, its directory, and the run.
      expect(built.args.slice(2, 8)).toEqual(["corvi-container", "docker", tag, file, dir, "run"]);
      expect(built.args).toContain(tag);
      // Another file is another image.
      expect(imageTagOf("FROM node:22\n")).not.toBe(tag);
      // A context it names is what the build sees, in place of the file's own directory.
      const inContext = await containerLaunch({
        ...input,
        container: { ...input.container, containerfile: file, context: "/profiles" },
      });
      expect(inContext.args.slice(4, 7)).toEqual([tag, file, "/profiles"]);
      // Only a tag that is to be built afresh leaves the runtime's cache aside.
      const asked: string[] = [];
      const afresh = await containerLaunch({
        ...input,
        container: { ...input.container, containerfile: file },
        buildAfresh: async (one) => asked.push(one) > 0,
      });
      expect(asked).toEqual([tag]);
      expect(afresh.args[1]).toContain('build --tag "$tag" --file "$file" --no-cache "$context"');
      expect(built.args[1]).not.toContain("--no-cache");

      await expect(
        containerLaunch({ ...input, container: { ...input.container, containerfile: join(dir, "none") } }),
      ).rejects.toThrow(/cannot read the Containerfile/);
      await expect(containerLaunch(input)).rejects.toThrow(/an image or a Containerfile/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the images Corvi built are read from Docker's and Podman's answers, with what uses them", () => {
    const docker = [
      "corvi-environment:aaaa\t1.2GB\t2026-12-20 10:00:00 +0100 CET",
      "node:24\t1.1GB\t2026-12-01 10:00:00 +0100 CET",
      "corvi-environment:bbbb\t300MB\t2026-12-21 10:00:00 +0100 CET",
    ].join("\n");
    expect(parseEnvironmentImages(docker, "corvi-environment:bbbb\nnode:24\n")).toEqual([
      {
        tag: "corvi-environment:aaaa",
        size: "1.2GB",
        created: "2026-12-20 10:00:00 +0100 CET",
        inUse: false,
      },
      { tag: "corvi-environment:bbbb", size: "300MB", created: "2026-12-21 10:00:00 +0100 CET", inUse: true },
    ]);
    // Podman names a local image under `localhost/`, and may list one twice.
    const podman =
      "localhost/corvi-environment:cccc\t12 MB\tnow\nlocalhost/corvi-environment:cccc\t12 MB\tnow\n";
    expect(parseEnvironmentImages(podman, "localhost/corvi-environment:cccc\n")).toEqual([
      { tag: "corvi-environment:cccc", size: "12 MB", created: "now", inUse: true },
    ]);
    expect(parseEnvironmentImages("", "")).toEqual([]);
    // A container whose image is named by ID: Docker's short one, Podman's whole one with a prefix.
    const byId =
      "corvi-environment:dddd\t1MB\tnow\t0123456789ab\ncorvi-environment:eeee\t1MB\tnow\tfedcba987654\n";
    expect(parseEnvironmentImages(byId, "0123456789ab\n").map((one) => one.inUse)).toEqual([true, false]);
    expect(
      parseEnvironmentImages(byId, `sha256:fedcba987654${"0".repeat(52)}\n`).map((one) => one.inUse),
    ).toEqual([false, true]);
    // A name that is no ID matches no image by ID.
    expect(parseEnvironmentImages(byId, "node:24\n").map((one) => one.inUse)).toEqual([false, false]);
    // A dangling image has no tag to remove it by.
    expect(parseEnvironmentImages("corvi-environment:<none>\t1MB\tnow\n", "")).toEqual([]);
  });

  test("a runtime that cannot answer fails the listing: no image is called unused for want of one", async () => {
    const dir = await testTempDir("images-unanswered");
    try {
      // It lists images, but cannot say which containers there are.
      const program = join(dir, "runtime");
      writeFileSync(
        program,
        '#!/bin/sh\ncase "$1" in images) printf "corvi-environment:aaaa\\t1MB\\tnow\\n" ;; *) echo "daemon gone" >&2; exit 1 ;; esac\n',
        { mode: 0o755 },
      );
      await expect(listEnvironmentImages({ program, kind: "docker" })).rejects.toThrow(/daemon gone/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a request to remove images names its tags, every one a string", () => {
    const base = { type: "images.remove", id: "x" } as const;
    expect(parseRequest({ ...base, tags: ["corvi-environment:aaaa"] })).toMatchObject({
      tags: ["corvi-environment:aaaa"],
    });
    expect(parseRequest({ ...base, tags: [1] })).toBeUndefined();
    expect(parseRequest({ ...base })).toBeUndefined();
  });

  test("a container is named for its worker, session and incarnation", () => {
    expect(containerName("abc", "w-12/x y", 3)).toBe("corvi-abc-w-12-x-y-3");
    expect(workerLabelOf("/a/host.sock")).toMatch(/^[0-9a-f]{12}$/);
    expect(workerLabelOf("/a/host.sock")).not.toBe(workerLabelOf("/b/host.sock"));
  });

  test("the foreground program is the terminal's foreground group, read from /proc", () => {
    const stats = [
      // tini, with no terminal of its own in the foreground group.
      "1 (tini) S 0 1 1 34816 7 4194560 0",
      "6 (sh) S 1 6 6 34816 7 4194560 0",
      "7 (my prog (x)) R 6 7 6 34816 7 4194560 0",
      // A process with no terminal says nothing.
      "9 (daemon) S 1 9 9 0 -1 4194560 0",
      "",
    ].join("\n");
    expect(foregroundOf(stats)).toBe("my prog (x)");
    expect(foregroundOf("9 (daemon) S 1 9 9 0 -1 0")).toBeUndefined();
    expect(foregroundOf("")).toBeUndefined();
  });

  test("a session's container is read strictly", () => {
    const open = { type: "session.open", id: "s1", backend: "container" } as const;
    const container = {
      image: "node:24",
      mounts: [{ source: "/a", target: "/a", readOnly: true }],
      ports: [3000],
      api: { socket: "/a/corvi.sock", target: "127.0.0.1:4000" },
    };
    expect(parseRequest({ ...open, container })).toEqual({ ...open, container });
    const built = { mounts: [], containerfile: "/a/Containerfile", context: "/profiles" };
    expect(parseRequest({ ...open, container: built })).toEqual({ ...open, container: built });
    // Anything it cannot read refuses the request: a dropped mount is another container.
    const refused = [
      { ...container, mounts: [{ source: "/a" }] },
      { ...container, ports: [0] },
      { ...container, ports: ["3000"] },
      { ...container, image: undefined },
      { ...container, containerfile: "/a/Containerfile" },
      { ...container, api: { socket: "/a/corvi.sock" } },
      // A context is a build's: never beside an image, and always a path.
      { ...container, context: "/profiles" },
      { ...built, context: 7 },
      { image: "node:24" },
    ];
    for (const one of refused) expect(parseRequest({ ...open, container: one })).toBeUndefined();
  });
});

// --- a host with a stand-in runtime ---------------------------------------------------------------

const FAKE_RUNTIME = standInContainerRuntime();

type Fixture = {
  readonly dir: string;
  readonly client: HostClient;
  readonly pid: number;
  readonly log: string;
};

/** A host whose runtime is `runtime`, in a directory of its own. The host takes its environment
 * from the process that starts it, so the names are set around the start and put back. */
const openHost = async (runtime: string | undefined): Promise<Fixture> => {
  const dir = await testTempDir("container-host");
  const log = join(dir, "runtime.log");
  const before = { runtime: process.env.CORVI_CONTAINER_RUNTIME, log: process.env.FAKE_RUNTIME_LOG };
  if (runtime !== undefined) process.env.CORVI_CONTAINER_RUNTIME = runtime;
  process.env.FAKE_RUNTIME_LOG = log;
  try {
    const { client } = await ensureHost({
      socket: join(dir, "host.sock"),
      checkout: dir,
      buildId: "test",
      runtime: "node",
    });
    return { dir, client, pid: (await client.info()).pid, log };
  } finally {
    if (before.runtime === undefined) delete process.env.CORVI_CONTAINER_RUNTIME;
    else process.env.CORVI_CONTAINER_RUNTIME = before.runtime;
    if (before.log === undefined) delete process.env.FAKE_RUNTIME_LOG;
    else process.env.FAKE_RUNTIME_LOG = before.log;
  }
};

const closeHost = async (fixture: Fixture): Promise<void> => {
  await fixture.client.shutdown().catch(() => undefined);
  fixture.client.close();
  await until(
    async () => {
      try {
        process.kill(fixture.pid, 0);
        return true;
      } catch {
        return false;
      }
    },
    false,
    5000,
  ).catch(() => {
    try {
      process.kill(fixture.pid, "SIGKILL");
    } catch {
      // already gone
    }
  });
  await rm(fixture.dir, { recursive: true, force: true });
};

const calls = (fixture: Fixture): string[] =>
  existsSync(fixture.log) ? readFileSync(fixture.log, "utf8").split("\n").filter(Boolean) : [];

describe("a host with a container runtime", () => {
  test("a worker whose runtime does not answer has the host backend alone", async () => {
    // The run's own setting: a program that is not there.
    const fixture = await openHost(undefined);
    try {
      const { worker } = await fixture.client.describe();
      expect(worker.backends).toEqual(["host"]);
      expect(worker.runtime).toBeUndefined();
      await expect(
        fixture.client.open("boxed", {
          cwd: fixture.dir,
          backend: "container",
          container: { image: "node:24", mounts: [] },
        }),
      ).rejects.toBeInstanceOf(BackendUnavailableError);
    } finally {
      await closeHost(fixture);
    }
  }, 30_000);

  test("a container session runs under the pty with its variables, and its container goes with it", async () => {
    const fixture = await openHost(FAKE_RUNTIME);
    try {
      const { worker } = await fixture.client.describe();
      expect(worker.backends).toEqual(["host", "container"]);
      expect(worker.runtime).toBe(FAKE_RUNTIME);
      // A starting host looks for what an earlier one on its socket left.
      const label = workerLabelOf(join(fixture.dir, "host.sock"));
      const looked = `ps --all --quiet --filter label=corvi.worker=${label}`;
      // It looks while it starts, not before it answers.
      await until(async () => calls(fixture).includes(looked), true);

      const work = join(fixture.dir, "work");
      await mkdir(work);
      const out = join(work, "out.txt");
      let output = "";
      fixture.client.onData("boxed", (data) => {
        output += data.toString("utf8");
      });
      const opened = await fixture.client.open("boxed", {
        cwd: work,
        // The worker's own environment is not the container's: only what is set arrives.
        environment: { inherit: true, set: { GREETING: "from the opener", HOME: work } },
        command: [
          "/bin/sh",
          "-c",
          'printf "%s|%s|%s" "$GREETING" "$HOME" "$CORVI_SESSION_ID" > out.txt; echo done; sleep 30',
        ],
        backend: "container",
        container: { image: "node:24", mounts: [{ source: work, target: work }], ports: [3999] },
      });
      expect(opened.opened).toBe(true);
      await fixture.client.attach("boxed");
      await until(async () => existsSync(out) && output.includes("done"), true, 10_000);
      expect(readFileSync(out, "utf8")).toBe(`from the opener|${work}|boxed`);

      const name = containerName(label, "boxed", opened.incarnation);
      const runCall = calls(fixture).find((call) => call.startsWith("run "))!;
      expect(runCall).toContain(`--name ${name}`);
      expect(runCall).toContain(`--volume ${work}:${work}`);
      expect(runCall).toContain("--publish 127.0.0.1:3999:3999");
      expect(runCall).toContain(`--user ${process.getuid?.()}:${process.getgid?.()}`);
      // The opener's value is passed by name; HOME, which the worker has too, is stated.
      expect(runCall).toContain("--env GREETING ");
      expect(runCall).toContain(`--env HOME=${work}`);
      expect(runCall).not.toContain("from the opener");

      // Its foreground program is read from inside, where the worker's `ps` cannot look.
      await until(
        async () => {
          await fixture.client.list();
          return calls(fixture).some((call) => call.startsWith(`exec ${name} sh -c`));
        },
        true,
        10_000,
      );

      // Killing the session removes the container: the runtime's client dying does not.
      await fixture.client.kill("boxed");
      await until(async () => calls(fixture).includes(`rm --force ${name}`), true, 10_000);
      await until(
        async () => (await fixture.client.list()).find((one) => one.id === "boxed")?.alive,
        false,
        10_000,
      );
    } finally {
      await closeHost(fixture);
    }
  }, 60_000);

  test("a Containerfile is built once, in the terminal that asked", async () => {
    const fixture = await openHost(FAKE_RUNTIME);
    try {
      const file = join(fixture.dir, "Containerfile");
      writeFileSync(file, "FROM node:24\n");
      let output = "";
      for (const id of ["first", "second"]) {
        fixture.client.onData(id, (data) => {
          output += data.toString("utf8");
        });
        await fixture.client.open(id, {
          cwd: fixture.dir,
          command: ["/bin/sh", "-c", `echo ran-${id}`],
          backend: "container",
          container: { containerfile: file, mounts: [] },
        });
        await fixture.client.attach(id);
        await until(async () => output.includes(`ran-${id}`), true, 10_000);
      }
      const tag = imageTagOf("FROM node:24\n");
      expect(calls(fixture).filter((call) => call.startsWith("build "))).toEqual([
        `build --tag ${tag} --file ${file} ${fixture.dir}`,
      ]);
      // The build's own output reached the terminal.
      expect(output).toContain("built");

      // The worker lists the image it built, and removes it when asked; another name it refuses.
      expect(await fixture.client.images()).toEqual([
        { tag, size: "12MB", created: "2026-12-21 10:00:00", inUse: false },
      ]);
      expect(await fixture.client.removeImages([tag, "node:24"])).toEqual({
        removed: [tag],
        failed: [{ tag: "node:24", reason: "not an image Corvi built" }],
      });
      expect(await fixture.client.images()).toEqual([]);
    } finally {
      await closeHost(fixture);
    }
  }, 60_000);

  test("a session's API socket forwards to the address only the worker can reach", async () => {
    const fixture = await openHost(FAKE_RUNTIME);
    const api = createServer((incoming, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ path: incoming.url, change: incoming.headers["x-change"] }));
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    try {
      const address = api.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      const socket = join(fixture.dir, "corvi.sock");
      await fixture.client.open("boxed", {
        cwd: fixture.dir,
        command: ["/bin/sh", "-c", "sleep 30"],
        backend: "container",
        container: { image: "node:24", mounts: [], api: { socket, target: `127.0.0.1:${port}` } },
      });
      await until(async () => existsSync(socket), true, 10_000);
      const answer = await new Promise<string>((resolve, reject) => {
        const call = request(
          { socketPath: socket, path: "/api/health", headers: { "x-change": "one" } },
          (response) => {
            let body = "";
            response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
            response.on("end", () => resolve(body));
          },
        );
        call.on("error", reject);
        call.end();
      });
      expect(JSON.parse(answer)).toEqual({ path: "/api/health", change: "one" });

      // A server that restarted listens elsewhere, and says so: the same socket leads there.
      const next = createServer((_incoming, response) => response.end("the next server"));
      await new Promise<void>((resolve) => next.listen(0, "127.0.0.1", resolve));
      try {
        const at = next.address();
        await fixture.client.api(`127.0.0.1:${typeof at === "object" && at !== null ? at.port : 0}`);
        const moved = await new Promise<string>((resolve, reject) => {
          // A connection of its own: one kept open still leads where it was made to.
          const call = request({ socketPath: socket, path: "/", agent: false }, (response) => {
            let body = "";
            response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
            response.on("end", () => resolve(body));
          });
          call.on("error", reject);
          call.end();
        });
        expect(moved).toBe("the next server");
      } finally {
        next.close();
      }

      // The socket goes with the session.
      await fixture.client.kill("boxed");
      await until(async () => existsSync(socket), false, 10_000);
    } finally {
      api.close();
      await closeHost(fixture);
    }
  }, 60_000);
});

/** The machine's own runtime, when one answers: `docker` or `podman` whose daemon can be asked. */
const machineRuntime = ["docker", "podman"].find((program) => {
  try {
    return Bun.spawnSync([program, "version"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
  } catch {
    return false;
  }
});

describe("a session in a container of the machine's own runtime", () => {
  // Skipped where no runtime answers, and reported so: the stand-in above cannot say whether a
  // real runtime takes these arguments. It builds the built-in profile's Containerfile, which pulls its base.
  test.skipIf(machineRuntime === undefined)(
    "writes a file the worker's user owns, and reaches the API through its socket",
    async () => {
      const fixture = await openHost(machineRuntime);
      const api = createServer((incoming, response) =>
        response.writeHead(200, { "content-type": "text/plain" }).end(`asked ${incoming.url ?? ""}`),
      );
      await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
      try {
        const address = api.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        const socket = join(fixture.dir, "corvi.sock");
        const made = join(fixture.dir, "made.txt");
        const answer = join(fixture.dir, "answer.txt");
        // The built-in profile's body, as the server writes it for a build.
        const containerfile = join(fixture.dir, "build", "Containerfile");
        await mkdir(join(fixture.dir, "build"));
        const profile = readFileSync(join(builtinContainerProfilesDir(), "default.container.md"), "utf8");
        writeFileSync(containerfile, `${profile.slice(profile.indexOf("\n---\n") + 5).trim()}\n`);
        await fixture.client.open("real", {
          cwd: fixture.dir,
          command: [
            "/bin/sh",
            "-c",
            `echo from-inside > ${made}; curl -s --unix-socket ${socket} http://corvi/api/health > ${answer}; sleep 30`,
          ],
          backend: "container",
          container: {
            containerfile,
            mounts: [{ source: fixture.dir, target: fixture.dir }],
            api: { socket, target: `127.0.0.1:${port}` },
          },
        });
        await until(async () => existsSync(answer) && readFileSync(answer, "utf8") !== "", true, 540_000);
        expect(readFileSync(made, "utf8").trim()).toBe("from-inside");
        expect(statSync(made).uid).toBe(process.getuid?.() ?? -1);
        expect(readFileSync(answer, "utf8")).toBe("asked /api/health");
        await fixture.client.kill("real");
      } finally {
        api.close();
        await closeHost(fixture);
      }
    },
    600_000,
  );
});
