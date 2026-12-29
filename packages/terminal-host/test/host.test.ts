import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import {
  ensureHost,
  HostClient,
  hostUnbuilt,
  restartHost,
  SessionNotFoundError,
  type EnsureOptions,
  type SessionInfo,
} from "../src/node/host-client.ts";
import { hostBuildId, mismatches } from "../src/node/host-identity.ts";
import { PROTOCOL } from "../src/protocol.ts";
import { testTempDir } from "@corvi/test-support/temp";
import { until, waitFor } from "@corvi/test-support/wait";

/**
 * The terminal host's own suite: real hosts, each in its own temp directory, driven through the client.
 * The rules it is made of (requests, status sequences, titles, jobs, the replay ring) have their tests
 * beside them, in `host/src/*_tests.blood`: `bun run test:host`.
 */

// --- identity ---------------------------------------------------------------------------------------

describe("terminal host identity", () => {
  test("names every difference with both values, in a stable order", () => {
    const ours = { checkout: "/a", buildId: "aaa", protocol: 2 };
    expect(mismatches(ours, ours)).toEqual([]);
    expect(mismatches(ours, { checkout: "/b", buildId: "bbb", protocol: 1 })).toEqual([
      { kind: "checkout", theirs: "/b", ours: "/a" },
      { kind: "build", theirs: "bbb", ours: "aaa" },
      { kind: "protocol", theirs: 1, ours: 2 },
    ]);
    expect(mismatches(ours, { ...ours, buildId: "bbb" })).toEqual([
      { kind: "build", theirs: "bbb", ours: "aaa" },
    ]);
  });

  test("a host that is not built says how to build it", () => {
    expect(hostUnbuilt()).toBeUndefined();
    expect(hostUnbuilt("/nowhere/corvi-terminal-host")).toContain("bun run build:host");
  });

  /** A small package like the host's. */
  const writeHostPackage = (dir: string): string => {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "package.blood"), 'Package { name: "host", toolchain: "1.0.0" }\n');
    writeFileSync(join(dir, "package.lock"), "[]\n");
    writeFileSync(join(dir, "src", "main.blood"), "namespace host.main\n");
    writeFileSync(join(dir, "src", "wait.c"), "int wait;\n");
    writeFileSync(join(dir, "src", "main_tests.blood"), "namespace host.main\n");
    writeFileSync(join(dir, "README.md"), "# Host\n");
    return dir;
  };

  test("is a content hash of what the host is made of, and nothing else", async () => {
    expect(hostBuildId()).toMatch(/^[0-9a-f]{12}$/);
    const dir = await testTempDir("host-identity");
    try {
      const host = writeHostPackage(dir);
      const first = hostBuildId(host);
      // A test or a note is not in the program: changing one must not ask for a host restart.
      writeFileSync(join(dir, "src", "main_tests.blood"), "// changed\n");
      writeFileSync(join(dir, "README.md"), "changed\n");
      expect(hostBuildId(host)).toBe(first);
      const seen = new Set([first]);
      for (const source of [
        "package.blood",
        "package.lock",
        "src/main.blood",
        "src/wait.c",
        "src/new.blood",
      ]) {
        writeFileSync(join(dir, source), "changed\n");
        expect(seen).not.toContain(hostBuildId(host));
        seen.add(hostBuildId(host));
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("is the same for the same code in another checkout", async () => {
    const one = await testTempDir("host-identity-one");
    const two = await testTempDir("host-identity-two");
    try {
      expect(hostBuildId(writeHostPackage(one))).toBe(hostBuildId(writeHostPackage(two)));
    } finally {
      await rm(one, { recursive: true, force: true });
      await rm(two, { recursive: true, force: true });
    }
  });
});

// --- the process ----------------------------------------------------------------------------------

type HostFixture = {
  readonly dir: string;
  readonly options: EnsureOptions;
  readonly client: HostClient;
  readonly pid: number;
};

/** Start a host for one test and hand back the connected client. */
const openHost = async (idleMs?: number): Promise<HostFixture> => {
  const dir = await testTempDir("host");
  const socket = join(dir, "host.sock");
  const options: EnsureOptions = {
    socket,
    checkout: dir,
    buildId: "test",
    ...(idleMs !== undefined ? { idleMs } : {}),
  };
  const { client } = await ensureHost(options);
  return { dir, options, client, pid: (await client.info()).pid };
};

/** Shut the host down and remove its directory. Ownership is ours (we spawned it), so a stuck
 * host is killed by its recorded pid, never by name. */
const closeHost = async (fixture: HostFixture): Promise<void> => {
  await fixture.client.shutdown().catch(() => undefined);
  fixture.client.close();
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (!alive(fixture.pid)) break;
    await Bun.sleep(20); // the poll's step
  }
  try {
    process.kill(fixture.pid, "SIGKILL");
  } catch {
    // already gone
  }
  await rm(fixture.dir, { recursive: true, force: true });
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const session = (sessions: readonly SessionInfo[], id: string): SessionInfo | undefined =>
  sessions.find((entry) => entry.id === id);

/** More than a typed line and its echo. How far a flood comes before it is held up depends on the pieces it comes in:
 * a client is behind by its messages, and small ones are mostly not output. */
const FLOWING = 10_000;

/** Wait until a flood stands still, and say how far it came. */
const heldUp = async (emitted: () => Promise<number>): Promise<number> => {
  let held = -1;
  await waitFor("the flood to be held up", async () => {
    const before = held;
    // The sampling interval: a program that still runs prints in far less.
    await Bun.sleep(300);
    held = await emitted();
    return held === before;
  });
  return held;
};

/** Speak the raw protocol on a fresh connection: handshake, send lines, collect replies. */
const rawExchange = async (
  socketPath: string,
  rawLines: readonly string[],
  /** How many replies the lines get. */
  expected: number,
): Promise<Record<string, unknown>[]> => {
  const token = readFileSync(`${socketPath}.token`, "utf8").trim();
  const socket: Socket = connect(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  const replies: Record<string, unknown>[] = [];
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline === -1) break;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim()) replies.push(JSON.parse(line) as Record<string, unknown>);
    }
  });
  socket.write(`${JSON.stringify({ type: "hello", token, requestId: 1 })}\n`);
  await waitFor("the welcome", async () => replies.some((reply) => reply.type === "welcome"));
  const welcomed = replies.length;
  for (const line of rawLines) socket.write(line.endsWith("\n") ? line : `${line}\n`);
  await waitFor("the replies", async () => replies.length >= welcomed + expected);
  socket.destroy();
  return replies;
};

describe("terminal host", () => {
  test("a client that stops reading makes the program wait, and gets all of it when it reads on", async () => {
    const fixture = await openHost();
    const other = await HostClient.connect(fixture.options.socket);
    try {
      const total = 40_000_000;
      const emitted = async (): Promise<number> => session(await other.list(), "flood")?.lastSeq ?? 0;
      let received = 0;
      let contiguous = true;
      let exited = false;
      fixture.client.onData("flood", (data, _incarnation, seq) => {
        contiguous &&= seq === received;
        received += data.length;
      });
      fixture.client.onExit("flood", () => {
        exited = true;
      });
      await fixture.client.open("flood", {
        cwd: fixture.dir,
        // `stty` so the pty does not turn each newline into two bytes.
        command: ["sh", "-c", `stty -opost; read go; yes 0123456789abcdef | head -c ${total}`],
      });
      await fixture.client.attach("flood");
      fixture.client.pauseReading("test");
      await other.write("flood", "go\n");

      // The program is held up far short of its end, and stays there.
      await waitFor("the flood to start", async () => (await emitted()) > FLOWING);
      const held = await heldUp(emitted);
      expect(held).toBeLessThan(total / 4);

      // A session nobody is slow on is not held up with it.
      const seen: string[] = [];
      other.onData("calm", (data) => seen.push(data.toString("utf8")));
      await other.open("calm", { cwd: fixture.dir, command: ["sh", "-c", "echo CALM; read wait"] });
      await other.attach("calm");
      await waitFor("the other session's output", async () => seen.join("").includes("CALM"));

      fixture.client.resumeReading("test");
      await waitFor("the flood to end", async () => exited);
      expect(contiguous).toBe(true);
      expect(received).toBeGreaterThanOrEqual(total);
    } finally {
      other.close();
      await closeHost(fixture);
    }
  }, 60_000);

  test("with two clients on one session, the program waits for the slow one and both get all of it", async () => {
    const fixture = await openHost();
    const fast = await HostClient.connect(fixture.options.socket);
    try {
      const total = 40_000_000;
      const emitted = async (): Promise<number> => session(await fast.list(), "flood")?.lastSeq ?? 0;
      const reader = (client: HostClient): { received: () => number; contiguous: () => boolean } => {
        let received = 0;
        let contiguous = true;
        client.onData("flood", (data, _incarnation, seq) => {
          contiguous &&= seq === received;
          received += data.length;
        });
        return { received: () => received, contiguous: () => contiguous };
      };
      const slowReader = reader(fixture.client);
      const fastReader = reader(fast);
      await fixture.client.open("flood", {
        cwd: fixture.dir,
        command: ["sh", "-c", `stty -opost; read go; yes 0123456789abcdef | head -c ${total}`],
      });
      await fixture.client.attach("flood");
      await fast.attach("flood");
      fixture.client.pauseReading("test");
      await fast.write("flood", "go\n");

      await waitFor("the flood to start", async () => (await emitted()) > FLOWING);
      const held = await heldUp(emitted);
      expect(held).toBeLessThan(total / 4);
      // The client that reads has everything the program printed so far.
      await waitFor("the fast client to catch up", async () => fastReader.received() >= held);

      fixture.client.resumeReading("test");
      await waitFor("both clients to get the whole flood", async () =>
        [slowReader, fastReader].every((entry) => entry.received() >= total),
      );
      expect(slowReader.contiguous()).toBe(true);
      expect(fastReader.contiguous()).toBe(true);
    } finally {
      fast.close();
      await closeHost(fixture);
    }
  }, 60_000);

  test("an attach to a session the host does not have says so, and a listener leaving skips no other", async () => {
    const fixture = await openHost();
    try {
      await expect(fixture.client.attach("never-opened")).rejects.toBeInstanceOf(SessionNotFoundError);

      const heard: string[] = [];
      const first = (): void => {
        heard.push("first");
        fixture.client.offExit("s", first);
      };
      fixture.client.onExit("s", first);
      fixture.client.onExit("s", () => heard.push("second"));
      await fixture.client.open("s", { cwd: fixture.dir, command: ["sh", "-c", "exit 0"] });
      await fixture.client.attach("s");
      await waitFor("the exit", async () => heard.length === 2);
      expect(heard).toEqual(["first", "second"]);
    } finally {
      await closeHost(fixture);
    }
  }, 30_000);

  test("a program waiting for a client goes on when that client leaves", async () => {
    const fixture = await openHost();
    const other = await HostClient.connect(fixture.options.socket);
    try {
      const entry = async (): Promise<SessionInfo | undefined> => session(await other.list(), "flood");
      for (const leave of ["detach", "close"] as const) {
        const slow = await HostClient.connect(fixture.options.socket);
        await slow.open("flood", {
          cwd: fixture.dir,
          command: ["sh", "-c", "read go; yes 0123456789abcdef | head -c 40000000"],
        });
        await slow.attach("flood");
        slow.pauseReading("test");
        await other.write("flood", "go\n");
        await waitFor("the flood to start", async () => ((await entry())?.lastSeq ?? 0) > FLOWING);
        await heldUp(async () => (await entry())?.lastSeq ?? 0);
        expect((await entry())?.alive).toBe(true);
        // The detach's reply waits behind the output this client does not read.
        if (leave === "detach") void slow.detach("flood").catch(() => undefined);
        else slow.close();
        await waitFor(
          `the program to finish after the ${leave}`,
          async () => (await entry())?.alive === false,
        );
        slow.close();
      }
    } finally {
      other.close();
      await closeHost(fixture);
    }
  }, 60_000);

  test("opens a shell, attaches, runs a command, and records metadata", async () => {
    const fixture = await openHost();
    try {
      const seen: string[] = [];
      fixture.client.onData("s1", (data) => seen.push(data.toString("utf8")));
      await fixture.client.open("s1", {
        cwd: fixture.dir,
        command: ["/bin/sh"],
        cols: 80,
        rows: 24,
        metadata: { change: "C1", window: "W1" },
      });
      await fixture.client.attach("s1");
      // Typed at once: the pty keeps it until the shell reads.
      await fixture.client.write("s1", "echo MARK_$(( 0 + 1 ))_HERE\n");
      await waitFor("the marker to arrive", async () => seen.join("").includes("MARK_1_HERE"));
      expect(session(await fixture.client.list(), "s1")?.metadata).toEqual({ change: "C1", window: "W1" });

      const identity: string[] = [];
      fixture.client.onData("s2", (data) => identity.push(data.toString("utf8")));
      await fixture.client.open("s2", {
        cwd: fixture.dir,
        command: [
          "/bin/sh",
          "-c",
          'printf "ID=%s INC=%s\\n" "$CORVI_SESSION_ID" "$CORVI_SESSION_INCARNATION"; sleep 3',
        ],
      });
      await fixture.client.attach("s2");
      await waitFor("the identity to print", async () => identity.join("").includes("ID=s2 INC=1"));
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("adopts a host after the client detaches", async () => {
    const fixture = await openHost();
    try {
      fixture.client.close();
      const second = await ensureHost(fixture.options);
      try {
        expect(second.adopted).toBe(true);
        expect((await second.client.info()).pid).toBe(fixture.pid);
        expect(alive(fixture.pid)).toBe(true);
      } finally {
        await second.client.shutdown().catch(() => undefined);
        second.client.close();
      }
    } finally {
      await closeHost(fixture);
    }
  }, 30_000);

  test("keeps a host with a session in it, and says why it is not ours", async () => {
    const fixture = await openHost();
    try {
      await fixture.client.open("busy", {
        cwd: fixture.dir,
        command: ["/bin/sh", "-c", "sleep 30"],
        cols: 80,
        rows: 24,
      });
      const kept = await ensureHost({ ...fixture.options, buildId: "other" });
      try {
        expect(kept.adopted).toBe(true);
        expect(kept.stale).toEqual([{ kind: "build", theirs: "test", ours: "other" }]);
        expect((await kept.client.info()).pid).toBe(fixture.pid);
        expect(alive(fixture.pid)).toBe(true);
        // The whole point: the shell inside is still there to adopt.
        expect(session(await kept.client.list(), "busy")?.alive).toBe(true);
      } finally {
        // Adopted, so detach rather than shut the host down.
        kept.client.close();
      }
    } finally {
      await closeHost(fixture);
    }
  }, 30_000);

  test("keeps another checkout's host even with nothing alive in it", async () => {
    const fixture = await openHost();
    const other = await testTempDir("host-other");
    try {
      const kept = await ensureHost({ ...fixture.options, checkout: other });
      try {
        expect(kept.adopted).toBe(true);
        expect(kept.stale).toEqual([{ kind: "checkout", theirs: fixture.dir, ours: other }]);
        expect((await kept.client.info()).pid).toBe(fixture.pid);
      } finally {
        kept.client.close();
      }
    } finally {
      await closeHost(fixture);
      await rm(other, { recursive: true, force: true });
    }
  }, 30_000);

  test("keeps a host that only differs in build, even with nothing alive in it", async () => {
    // Nothing is lost by replacing an empty host, and it is still not this client's to take: the
    // decision is the user's, from the icon. Anything else would put a restart nobody asked for
    // under a running agent the moment the host became busy again.
    const fixture = await openHost();
    try {
      const kept = await ensureHost({ ...fixture.options, buildId: "other" });
      try {
        expect(kept.adopted).toBe(true);
        expect(kept.stale).toEqual([{ kind: "build", theirs: "test", ours: "other" }]);
        expect((await kept.client.info()).pid).toBe(fixture.pid);
        expect(alive(fixture.pid)).toBe(true);
      } finally {
        kept.client.close();
      }
    } finally {
      await closeHost(fixture);
    }
  }, 30_000);

  test("adopts a host that speaks another protocol rather than signalling it", async () => {
    const dir = await testTempDir("host-protocol");
    const socketPath = join(dir, "host.sock");
    writeFileSync(`${socketPath}.token`, "token", { mode: 0o600 });
    const owner = {
      pid: process.pid,
      socket: socketPath,
      checkout: dir,
      buildId: "test",
      protocol: PROTOCOL + 1,
      startedAt: new Date().toISOString(),
    };
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      let buffer = "";
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline === -1) break;
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.trim() === "") continue;
          const request = JSON.parse(line) as { type: string; requestId?: number };
          const reply =
            request.type === "hello"
              ? { type: "welcome", requestId: request.requestId, owner }
              : { type: "ok", request: request.type, requestId: request.requestId, owner };
          socket.write(`${JSON.stringify(reply)}\n`);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const adopted = await ensureHost({ socket: socketPath, checkout: dir, buildId: "test" });
      try {
        expect(adopted.adopted).toBe(true);
        expect(adopted.stale).toEqual([{ kind: "protocol", theirs: PROTOCOL + 1, ours: PROTOCOL }]);
      } finally {
        adopted.client.close();
      }
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("a session is opened with both `env`, for a protocol 1 host, and `environment`", async () => {
    const dir = await testTempDir("host-protocol-env");
    const socketPath = join(dir, "host.sock");
    writeFileSync(`${socketPath}.token`, "token", { mode: 0o600 });
    const opens: Record<string, unknown>[] = [];
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      let buffer = "";
      socket.on("data", (chunk: string) => {
        const lines = (buffer + chunk).split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines.filter((one) => one.trim() !== "")) {
          const request = JSON.parse(line) as { type: string; requestId?: number };
          if (request.type === "session.open") opens.push(request);
          const type = request.type === "hello" ? "welcome" : "ok";
          socket.write(`${JSON.stringify({ type, requestId: request.requestId, opened: true })}\n`);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const client = await HostClient.connect(socketPath);
      try {
        await client.open("s", { cwd: dir, env: { A: "1" } });
        expect(opens).toMatchObject([{ env: { A: "1" }, environment: { inherit: false, set: { A: "1" } } }]);
      } finally {
        client.close();
      }
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("restarting replaces the host and ends the sessions it held", async () => {
    const fixture = await openHost();
    try {
      await fixture.client.open("doomed", {
        cwd: fixture.dir,
        command: ["/bin/sh", "-c", "sleep 30"],
        cols: 80,
        rows: 24,
      });
      const restarted = await restartHost(fixture.options);
      try {
        expect(restarted.adopted).toBe(false);
        expect(restarted.stale).toEqual([]);
        expect((await restarted.client.info()).pid).not.toBe(fixture.pid);
        expect(await restarted.client.list()).toHaveLength(0);
        await waitFor("the old host to be gone", async () => !alive(fixture.pid));
      } finally {
        await restarted.client.shutdown().catch(() => undefined);
        restarted.client.close();
      }
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("adopts a running host from when it was a Node script, and the user's restart replaces it", async () => {
    const dir = await testTempDir("host-node");
    const socket = join(dir, "host.sock");
    const entry = join(dir, "old-checkout", "packages/terminal-host/src/node/host/main.ts");
    mkdirSync(dirname(entry), { recursive: true });
    // The part of that host this takes, with the owner record as it wrote it.
    writeFileSync(
      entry,
      `const { createServer } = require("node:net");
const { writeFileSync } = require("node:fs");
const socket = process.argv[process.argv.indexOf("--socket") + 1];
const owner = { pid: process.pid, socket, checkout: "/an/older/checkout", buildId: "node", protocol: ${PROTOCOL},
  startedAt: new Date().toISOString(), node: process.version, electron: null, bun: null };
const sessions = [{ id: "s", incarnation: 3, cwd: "/", pid: 1, createdAt: owner.startedAt, alive: true, lastSeq: 7 }];
createServer((client) => {
  let heard = "";
  client.on("data", (chunk) => {
    const lines = (heard + chunk).split("\\n");
    heard = lines.pop();
    for (const { type, requestId } of lines.filter(Boolean).map((line) => JSON.parse(line))) {
      const answer = type === "hello" ? { type: "welcome", owner }
        : { type: "ok", request: type, ...(type === "host.info" ? { owner } : {}), ...(type === "session.list" ? { sessions } : {}) };
      client.write(JSON.stringify({ ...answer, requestId }) + "\\n", () => type === "host.shutdown" && process.exit(0));
    }
  });
}).listen(socket, () => {
  writeFileSync(socket + ".token", "token", { mode: 0o600 });
  writeFileSync(socket + ".owner.json", JSON.stringify(owner));
  console.log("ready");
});
`,
    );
    const old = Bun.spawn([process.execPath, entry, "--socket", socket], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const options: EnsureOptions = { socket, checkout: dir, buildId: "test" };
    try {
      await old.stdout.getReader().read();
      const adopted = await ensureHost(options);
      try {
        expect(adopted.adopted).toBe(true);
        expect(adopted.stale).toEqual([
          { kind: "checkout", theirs: "/an/older/checkout", ours: dir },
          { kind: "build", theirs: "node", ours: "test" },
        ]);
        expect(session(await adopted.client.list(), "s")?.incarnation).toBe(3);
      } finally {
        adopted.client.close();
      }
      expect(alive(old.pid)).toBe(true);

      const restarted = await restartHost(options);
      try {
        await waitFor("the old host to be gone", async () => !alive(old.pid));
        expect(await restarted.client.list()).toEqual([]);
      } finally {
        await restarted.client.shutdown().catch(() => undefined);
        restarted.client.close();
      }
    } finally {
      old.kill();
      await old.exited;
      await rm(dir, { recursive: true, force: true });
    }
  }, 40_000);

  /** A process whose command line is a host's from when it was a script, for a given socket: what
   * the restart's signal path inspects. It only sleeps. */
  const preMoveHost = async (
    dir: string,
    forSocket: string,
    entry = "src/terminals/host/main.ts",
  ): Promise<Bun.Subprocess<"ignore", "pipe", "ignore">> => {
    const script = 'console.log("ready"); setInterval(() => {}, 1000)';
    const host = Bun.spawn(
      [process.execPath, "-e", script, join(dir, "old-checkout", entry), "--socket", forSocket],
      {
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    // Only once it runs is its command line its own.
    await host.stdout.getReader().read();
    return host;
  };

  /** The owner record a host writes beside its socket, naming `pid`. */
  const writeOwner = (socket: string, pid: number): void =>
    writeFileSync(
      `${socket}.owner.json`,
      JSON.stringify({
        pid,
        socket,
        checkout: "/an/older/checkout",
        buildId: "pre-move",
        protocol: PROTOCOL,
        startedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    );

  test.each([
    "src/terminals/host/main.ts",
    ...["terminals", "workers", "terminal-host"].map((name) => `packages/${name}/src/node/host/main.ts`),
  ])(
    "restarting stops a host started as the script it was before: %s",
    async (entry) => {
      // A host from before this one runs its entry of then. It has stopped
      // answering (no socket to connect to), so the restart's only hand is the signal, which it gives a
      // pid only when the command line is a host entry for this socket.
      const dir = await testTempDir("host-legacy");
      const socket = join(dir, "host.sock");
      const old = await preMoveHost(dir, socket, entry);
      try {
        writeOwner(socket, old.pid);
        const restarted = await restartHost({ socket, checkout: dir, buildId: "test" });
        try {
          await waitFor("the pre-move host to be stopped", async () => !alive(old.pid));
          expect((await restarted.client.info()).pid).not.toBe(old.pid);
        } finally {
          await restarted.client.shutdown().catch(() => undefined);
          restarted.client.close();
        }
      } finally {
        old.kill();
        await old.exited;
        await rm(dir, { recursive: true, force: true });
      }
    },
    40_000,
  );

  test("restarting never signals a host that serves another socket, whatever the record says", async () => {
    // A stale owner record can name a pid that is now another state directory's host. The entry
    // alone says "a host"; only the socket in its command line says "ours".
    const dir = await testTempDir("host-other-socket");
    const socket = join(dir, "host.sock");
    const other = await preMoveHost(dir, join(dir, "elsewhere", "host.sock"));
    try {
      writeOwner(socket, other.pid);
      const restarted = await restartHost({ socket, checkout: dir, buildId: "test" });
      try {
        const pid = (await restarted.client.info()).pid;
        expect(pid).not.toBe(other.pid);
        expect(alive(other.pid)).toBe(true);
      } finally {
        await restarted.client.shutdown().catch(() => undefined);
        restarted.client.close();
      }
    } finally {
      other.kill();
      await other.exited;
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("six concurrent callers end with exactly one host", async () => {
    const dir = await testTempDir("host");
    const options: EnsureOptions = {
      socket: join(dir, "host.sock"),
      checkout: dir,
      buildId: "test",
    };
    const results = await Promise.all(Array.from({ length: 6 }, () => ensureHost(options)));
    try {
      const pids = new Set(
        (await Promise.all(results.map((result) => result.client.info()))).map((owner) => owner.pid),
      );
      expect(pids.size).toBe(1);
      expect(results.filter((result) => !result.adopted).length).toBe(1);
    } finally {
      await results[0]!.client.shutdown().catch(() => undefined);
      for (const result of results) result.client.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("retains a killed session with its exit signal", async () => {
    const fixture = await openHost();
    try {
      await fixture.client.open("s", { cwd: fixture.dir, command: ["/bin/sh"], cols: 80, rows: 24 });
      await fixture.client.attach("s");
      // Its prompt: the shell is up, so the signal ends the shell and not what starts it.
      await waitFor(
        "the shell's prompt",
        async () => (session(await fixture.client.list(), "s")?.lastSeq ?? 0) > 0,
      );
      let exitSignal = 0;
      fixture.client.onExit("s", (_code, signal) => {
        exitSignal = signal;
      });
      await fixture.client.kill("s");
      await waitFor(
        "the session to be retained dead",
        async () => session(await fixture.client.list(), "s")?.alive === false,
      );
      const retained = session(await fixture.client.list(), "s");
      expect(retained?.signal).toBeGreaterThan(0);
      expect(exitSignal).toBeGreaterThan(0);
      expect(retained?.status).toBeUndefined();
      const attached = await fixture.client.attach("s", 0);
      expect(attached.alive).toBe(false);
      expect(attached.signal).toBeGreaterThan(0);
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("reopens an id with a new incarnation and no stale output", async () => {
    const fixture = await openHost();
    try {
      const seen: string[] = [];
      fixture.client.onData("r", (data) => seen.push(data.toString("utf8")));
      await fixture.client.open("r", { cwd: fixture.dir, command: ["/bin/sh"], cols: 80, rows: 24 });
      await fixture.client.attach("r");
      await fixture.client.write("r", "echo OLD_$(( 0 + 1 ))_MARK\n");
      await waitFor("the old marker", async () => seen.join("").includes("OLD_1_MARK"));
      const firstIncarnation = session(await fixture.client.list(), "r")?.incarnation ?? 0;
      let oldExits = 0;
      fixture.client.onExit("r", (_code, _signal, incarnation) => {
        if (incarnation === firstIncarnation) oldExits++;
      });
      await fixture.client.kill("r");
      await waitFor(
        "the old session to die",
        async () => session(await fixture.client.list(), "r")?.alive === false,
      );
      const reopened = await fixture.client.open("r", {
        cwd: fixture.dir,
        command: ["/bin/sh"],
        cols: 80,
        rows: 24,
      });
      expect(reopened.opened).toBe(true);
      expect(reopened.incarnation).toBe(firstIncarnation + 1);
      await waitFor("the old session's exit", async () => oldExits > 0);
      seen.length = 0;
      const attached = await fixture.client.attach("r", 0);
      expect(attached.incarnation).toBe(firstIncarnation + 1);
      await fixture.client.write("r", "echo NEW_$(( 0 + 1 ))_MARK\n");
      await waitFor("the new marker", async () => seen.join("").includes("NEW_1_MARK"));
      expect(seen.join("").includes("OLD_1_MARK")).toBe(false);
      // Once: a second one would have come before the new session's output.
      expect(oldExits).toBe(1);
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("reports truncation only once the output has settled", async () => {
    // Shrink the replay ring so the emitter outruns it without writing megabytes. The host reads the
    // override once, at startup, so it must be set before this test's host is spawned.
    const saved = process.env.CORVI_HOST_REPLAY_BYTES;
    process.env.CORVI_HOST_REPLAY_BYTES = "131072";
    const fixture = await openHost();
    try {
      const emitter = `for(let i=0;i<12000;i++)process.stdout.write("x".repeat(40)+"\\n");setTimeout(()=>{},6000)`;
      await fixture.client.open("big", {
        cwd: fixture.dir,
        command: [process.execPath, "-e", emitter],
        cols: 100,
        rows: 30,
      });
      await waitFor(
        "the output to settle past the buffer",
        async () => {
          const before = session(await fixture.client.list(), "big")?.lastSeq ?? 0;
          await Bun.sleep(150); // the sampling interval
          const after = session(await fixture.client.list(), "big")?.lastSeq ?? 0;
          return before === after && before > 300_000;
        },
        20_000,
      );
      const fromStart = await fixture.client.attach("big", 0);
      expect(fromStart.truncated).toBe(true);
      expect(fromStart.oldestSeq).toBeGreaterThan(0);
      const resume = await fixture.client.attach("big", fromStart.oldestSeq + 10);
      expect(resume.truncated).toBe(false);
      const negative = await fixture.client.attach("big", -5);
      expect(negative.truncated).toBe(true);
      await expect(fixture.client.attach("missing")).rejects.toThrow();
    } finally {
      await closeHost(fixture);
      if (saved === undefined) delete process.env.CORVI_HOST_REPLAY_BYTES;
      else process.env.CORVI_HOST_REPLAY_BYTES = saved;
    }
  }, 40_000);

  test("parses and strips OSC status and clears it when the session ends", async () => {
    const fixture = await openHost();
    try {
      const script = `const p=Buffer.from(JSON.stringify({status:"working",name:"pi",sessionName:"Fix login"}),"utf8").toString("base64");process.stdout.write("\\x1b]1337;corvi="+p+"\\x07");setTimeout(()=>{},3000)`;
      const seen: string[] = [];
      fixture.client.onData("osc", (data) => seen.push(data.toString("utf8")));
      await fixture.client.open("osc", {
        cwd: fixture.dir,
        command: [process.execPath, "-e", script],
        cols: 100,
        rows: 30,
      });
      await waitFor(
        "the status to be recorded",
        async () => session(await fixture.client.list(), "osc")?.status?.state === "working",
      );
      const status = session(await fixture.client.list(), "osc")?.status;
      expect(status?.name).toBe("pi");
      expect(status?.sessionName).toBe("Fix login");
      await fixture.client.attach("osc", 0);
      expect(seen.join("").includes("\x1b]1337;corvi=")).toBe(false);
      await fixture.client.kill("osc");
      await waitFor(
        "the status to clear on exit",
        async () =>
          session(await fixture.client.list(), "osc")?.alive === false &&
          session(await fixture.client.list(), "osc")?.status === undefined,
      );
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("records the terminal's own title without taking it out of the output", async () => {
    const fixture = await openHost();
    try {
      // A title is not a private channel like the reporter's: the display is entitled to it too.
      const script = `process.stdout.write("\\x1b]1;Window name\\x07");setTimeout(()=>{},3000)`;
      const seen: string[] = [];
      fixture.client.onData("title", (data) => seen.push(data.toString("utf8")));
      await fixture.client.open("title", {
        cwd: fixture.dir,
        command: [process.execPath, "-e", script],
        cols: 100,
        rows: 30,
      });
      await waitFor(
        "the title to be recorded",
        async () => session(await fixture.client.list(), "title")?.title === "Window name",
      );
      // A client attaching afterwards is replayed the same bytes, title included.
      await fixture.client.attach("title", 0);
      expect(seen.join("").includes("\x1b]1;Window name\x07")).toBe(true);
      await fixture.client.kill("title");
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("reports the directory the shell announces, and keeps the one it was opened in", async () => {
    const fixture = await openHost();
    try {
      // A prompt announces its cwd with OSC 7; the opening directory stays the session's own.
      const script = `process.stdout.write("\\x1b]7;file://host/tmp\\x07");setTimeout(()=>{},3000)`;
      await fixture.client.open("cwd", {
        cwd: fixture.dir,
        command: [process.execPath, "-e", script],
        cols: 80,
        rows: 24,
      });
      await waitFor(
        "the announced directory",
        async () => session(await fixture.client.list(), "cwd")?.workingDirectory === "/tmp",
      );
      expect(session(await fixture.client.list(), "cwd")?.cwd).toBe(fixture.dir);
      await fixture.client.kill("cwd");
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("reports the process in the foreground of a session", async () => {
    const fixture = await openHost();
    try {
      // The pty's child becomes the job itself, so no job control is needed to put one in front.
      await fixture.client.open("job", {
        cwd: fixture.dir,
        command: ["/bin/sh", "-c", "exec sleep 30"],
        cols: 80,
        rows: 24,
      });
      await waitFor(
        "the foreground job to be reported",
        async () => session(await fixture.client.list(), "job")?.job === "sleep",
      );
      // A dead session has no job: its pid may already belong to somebody else.
      await fixture.client.kill("job");
      await waitFor("the job to go with the session", async () => {
        const dead = session(await fixture.client.list(), "job");
        return dead?.alive === false && dead.job === undefined;
      });
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("write and resize are not applied after exit, and a data-less write is not applied", async () => {
    const fixture = await openHost();
    try {
      await fixture.client.open("live", {
        cwd: fixture.dir,
        command: ["/bin/sh", "-c", "sleep 30"],
        cols: 80,
        rows: 24,
      });
      await fixture.client.kill("live");
      await waitFor(
        "the session to die",
        async () => session(await fixture.client.list(), "live")?.alive === false,
      );
      expect(await fixture.client.write("live", "echo hi\n")).toBe(false);
      expect(await fixture.client.resize("live", 80, 24)).toBe(false);

      await fixture.client.open("alive", {
        cwd: fixture.dir,
        command: ["/bin/sh", "-c", "sleep 30"],
        cols: 80,
        rows: 24,
      });
      const replies = await rawExchange(
        fixture.options.socket,
        [JSON.stringify({ type: "session.write", id: "alive", requestId: 42 })],
        1,
      );
      expect(replies.find((reply) => reply.requestId === 42)?.applied).toBe(false);
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("error replies echo requestId, and the client surfaces id-less protocol errors", async () => {
    const fixture = await openHost();
    try {
      const replies = await rawExchange(
        fixture.options.socket,
        [JSON.stringify({ type: "bogus", requestId: 5 }), "this is not json"],
        2,
      );
      const unknown = replies.find((reply) => reply.requestId === 5);
      expect(unknown?.type).toBe("error");
      expect(unknown?.request).toBe("bogus");
      expect(replies.some((reply) => reply.type === "error" && reply.requestId === undefined)).toBe(true);
    } finally {
      await closeHost(fixture);
    }

    // A requestId-less error pushed by a host reaches the client's error listener.
    const dir = await testTempDir("host");
    const socketPath = join(dir, "fake.sock");
    writeFileSync(`${socketPath}.token`, "token", { mode: 0o600 });
    const owner = {
      pid: 1,
      socket: socketPath,
      checkout: dir,
      buildId: "x",
      protocol: PROTOCOL,
      startedAt: new Date().toISOString(),
    };
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      let buffer = "";
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline === -1) break;
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.trim() === "") continue;
          const request = JSON.parse(line) as { type: string; requestId?: number };
          if (request.type === "hello")
            socket.write(`${JSON.stringify({ type: "welcome", requestId: request.requestId, owner })}\n`);
        }
      });
      setTimeout(
        () => socket.write(`${JSON.stringify({ type: "error", request: "parse", message: "boom" })}\n`),
        30,
      );
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const client = await HostClient.connect(socketPath);
      const errors: { request: string; message: string }[] = [];
      client.onError((error) => errors.push(error));
      await waitFor("the id-less error", async () => errors.length > 0);
      expect(errors[0]).toEqual({ request: "parse", message: "boom" });
      client.close();
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 40_000);

  test("recovers from a host SIGKILL and evicts dead sessions at the cap", async () => {
    const fixture = await openHost();
    try {
      await fixture.client.open("s", {
        cwd: fixture.dir,
        command: ["/bin/sh", "-c", "sleep 30"],
        cols: 80,
        rows: 24,
      });
      process.kill(fixture.pid, "SIGKILL");
      await waitFor("the killed host to be gone", async () => !alive(fixture.pid));
      const recovered = await ensureHost(fixture.options);
      try {
        expect(recovered.adopted).toBe(false);
        expect((await recovered.client.info()).pid).not.toBe(fixture.pid);
        expect(await recovered.client.list()).toHaveLength(0);
      } finally {
        await recovered.client.shutdown().catch(() => undefined);
        recovered.client.close();
      }
    } finally {
      await closeHost(fixture);
    }

    const cap = await openHost();
    try {
      // One at a time, each watched to its exit: eviction is oldest-exit-first, and 66 shells that
      // all start together exit in whatever order the machine gives them. Waiting for each turns
      // "the oldest two went" from a claim about scheduling into a claim about the rule.
      for (let i = 0; i < 66; i++) {
        const id = `d${String(i).padStart(2, "0")}`;
        await cap.client.open(id, {
          cwd: cap.dir,
          command: ["/bin/sh", "-c", "exit 0"],
          cols: 40,
          rows: 10,
        });
        await until(async () => session(await cap.client.list(), id)?.alive === false, true, 15_000, 10);
      }
      const retained = await cap.client.list();
      expect(retained.length).toBe(64);
      expect(session(retained, "d00")).toBeUndefined();
      expect(session(retained, "d01")).toBeUndefined();
      expect(session(retained, "d02")).toBeDefined();
      expect(session(retained, "d65")).toBeDefined();
    } finally {
      await closeHost(cap);
    }
  }, 60_000);

  test("shuts down when idle and keeps a live session up", async () => {
    const live = await openHost(500);
    try {
      await live.client.open("keep", {
        cwd: live.dir,
        command: ["/bin/sh", "-c", "sleep 30"],
        cols: 80,
        rows: 24,
      });
      // Past twice the idle time (500 ms) it was started with.
      await Bun.sleep(1200);
      expect(alive(live.pid)).toBe(true);
      await live.client.kill("keep");
      await waitFor(
        "the session to die",
        async () => session(await live.client.list(), "keep")?.alive === false,
      );
      live.client.close();
      await waitFor("the idle host to exit", async () => !alive(live.pid), 5000);
    } finally {
      await closeHost(live);
    }
  }, 40_000);

  /** Open a session that runs this in a shell, and collect what it prints. */
  const runShell = async (fixture: HostFixture, id: string, script: string): Promise<() => string> => {
    const seen: string[] = [];
    fixture.client.onData(id, (data) => seen.push(data.toString("utf8")));
    await fixture.client.open(id, { cwd: fixture.dir, command: ["/bin/sh", "-c", script] });
    await fixture.client.attach(id);
    return () => seen.join("");
  };

  test("reports an exit with all of the output, also while a background job holds the terminal", async () => {
    const fixture = await openHost();
    try {
      let exitCode: number | undefined;
      fixture.client.onExit("s", (code) => (exitCode = code));
      // The job ignores the hangup that comes with the shell's end, and keeps the terminal open.
      const output = await runShell(
        fixture,
        "s",
        "trap '' HUP; sleep 30 & echo $! > job; head -c 200000 /dev/zero | tr '\\0' x; echo LAST; exit 3",
      );
      try {
        await waitFor("the exit", async () => exitCode !== undefined);
        expect(exitCode).toBe(3);
        expect(output().trimEnd().endsWith("LAST")).toBe(true);
        expect(session(await fixture.client.list(), "s")).toMatchObject({ alive: false, exitCode: 3 });
      } finally {
        process.kill(Number(readFileSync(join(fixture.dir, "job"), "utf8")), "SIGKILL");
      }
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("a job that prints for ever keeps neither its session from ending nor the host from answering", async () => {
    const fixture = await openHost();
    try {
      let exitCode: number | undefined;
      fixture.client.onExit("s", (code) => (exitCode = code));
      await runShell(fixture, "s", "trap '' HUP; yes & exit 4");
      await waitFor("the exit", async () => exitCode !== undefined);
      expect(exitCode).toBe(4);
      expect(await fixture.client.list()).toHaveLength(1);
    } finally {
      await closeHost(fixture);
    }
  }, 30_000);

  test("a program that reads nothing holds up no other, and gets all that was typed when it reads", async () => {
    const fixture = await openHost();
    try {
      const total = 1_000_000;
      const output = await runShell(
        fixture,
        "deaf",
        `stty raw -echo; echo READY; while [ ! -e go ]; do sleep 0.05; done; head -c ${total} | cksum`,
      );
      await waitFor("the program", async () => output().includes("READY"));
      const typed = Buffer.alloc(total, "x");
      expect(await fixture.client.write("deaf", typed)).toBe(true);
      const other = await runShell(fixture, "other", "echo OTHER; read line");
      await waitFor("the other session", async () => other().includes("OTHER"));
      writeFileSync(join(fixture.dir, "go"), "");
      const expected = Bun.spawnSync(["cksum"], { stdin: typed }).stdout.toString().trim();
      await waitFor("the program to have read it all", async () => output().includes(expected));
    } finally {
      await closeHost(fixture);
    }
  }, 40_000);

  test("a command that cannot be started is a session that ended, and says why", async () => {
    const fixture = await openHost();
    try {
      for (const [id, options] of [
        ["command", { cwd: fixture.dir, command: ["no-such-command-of-corvi"] }],
        ["directory", { cwd: join(fixture.dir, "gone"), command: ["/bin/sh"] }],
      ] as const) {
        const seen: string[] = [];
        fixture.client.onData(id, (data) => seen.push(data.toString("utf8")));
        const { opened } = await fixture.client.open(id, { ...options, command: [...options.command] });
        expect(opened).toBe(true);
        expect(await fixture.client.attach(id)).toMatchObject({ alive: false, exitCode: 1, signal: 0 });
        expect(seen.join("")).toContain("could not be started");
      }
    } finally {
      await closeHost(fixture);
    }
  }, 30_000);

  test("a session has the environment it was given, and the host's own names in it", async () => {
    const fixture = await openHost();
    try {
      const seen: string[] = [];
      fixture.client.onData("s", (data) => seen.push(data.toString("utf8")));
      await fixture.client.open("s", {
        cwd: fixture.dir,
        command: ["/usr/bin/env"],
        env: { MINE: "1", CORVI_SESSION_ID: "another", TERM: "dumb" },
      });
      await waitFor(
        "the program to end",
        async () => session(await fixture.client.list(), "s")?.alive === false,
      );
      await fixture.client.attach("s", 0);
      const lines = seen.join("").trim().split("\r\n").toSorted();
      expect(lines).toEqual([
        "CORVI_SESSION_ID=s",
        "CORVI_SESSION_INCARNATION=1",
        "MINE=1",
        "TERM=xterm-256color",
      ]);
    } finally {
      await closeHost(fixture);
    }
  }, 30_000);

  test("a host that cannot start says why at once", async () => {
    const dir = await testTempDir("host");
    try {
      // No system takes a socket path this long.
      const long = join(dir, "x".repeat(150));
      mkdirSync(long);
      const socket = join(long, "host.sock");
      await expect(ensureHost({ socket, checkout: dir, buildId: "test" })).rejects.toThrow(
        /did not come up.*terminal host: .*host\.sock: /s,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 8_000);
});
