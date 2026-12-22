import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { rpcPeer, type FrameTransport, type RpcPeer } from "../src/node/remote/rpc.ts";
import { workerService, type RemoteExecResult } from "../src/node/remote/service.ts";
import { packDirectory, receiveDirectory, unpackDirectory } from "../src/node/remote/archive.ts";
import { testTempDir } from "@corvi/test-support/temp";

/**
 * What a server asks a worker on another machine for besides its sessions, over a pair of
 * connected ends in this process: the framing, the worker's answers and their confinement to its
 * root, and a checkout moved as git sees it.
 */
const tmp = await testTempDir("worker-remote");
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Two ends of one connection. Frames arrive in order, on a later turn, as a socket's do. */
const connected = (): { readonly a: FrameTransport; readonly b: FrameTransport } => {
  const end = (): {
    transport: FrameTransport;
    deliver: (frame: string | Uint8Array) => void;
    closed: () => void;
  } => {
    const frames: ((frame: string | Uint8Array) => void)[] = [];
    const closes: (() => void)[] = [];
    let peer: { deliver: (frame: string | Uint8Array) => void; closed: () => void } | undefined;
    const self = {
      deliver: (frame: string | Uint8Array) =>
        queueMicrotask(() => frames.forEach((listener) => listener(frame))),
      closed: () => closes.forEach((listener) => listener()),
      attach: (other: typeof peer) => (peer = other),
      transport: {
        send: (frame: string | Uint8Array) =>
          peer?.deliver(typeof frame === "string" ? frame : frame.slice()),
        onFrame: (listener: (frame: string | Uint8Array) => void) => void frames.push(listener),
        onClose: (listener: () => void) => void closes.push(listener),
        close: () => {
          self.closed();
          peer?.closed();
        },
      } satisfies FrameTransport,
    };
    return self as never;
  };
  const a = end() as ReturnType<typeof end> & { attach: (other: unknown) => void };
  const b = end() as ReturnType<typeof end> & { attach: (other: unknown) => void };
  a.attach(b);
  b.attach(a);
  return { a: a.transport, b: b.transport };
};

const git = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, encoding: "utf8" });

/** A repository with a tracked file, an untracked one, an ignored one and a deleted tracked one. */
const aCheckout = (name: string): string => {
  const dir = join(tmp, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "build/\n");
  writeFileSync(join(dir, "src", "kept.txt"), "tracked\n");
  writeFileSync(join(dir, "gone.txt"), "to be deleted\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  rmSync(join(dir, "gone.txt"));
  writeFileSync(join(dir, "new file.txt"), "untracked\n");
  mkdirSync(join(dir, "build"));
  writeFileSync(join(dir, "build", "out.bin"), "ignored\n");
  return dir;
};

const serverAndWorker = (root: string): { server: RpcPeer; worker: RpcPeer } => {
  const { a, b } = connected();
  return { server: rpcPeer(a, {}), worker: rpcPeer(b, workerService(root)) };
};

test("a request is answered, a refusal is an error with the reason, and a closed connection fails what waits", async () => {
  const { a, b } = connected();
  const asking = rpcPeer(a, {});
  const answering = rpcPeer(b, {
    double: async (params) => ({ value: Number(params.n) * 2 }),
    never: () => new Promise(() => undefined),
  });
  expect(await asking.call("double", { n: 21 })).toEqual({ value: 42 });
  await expect(asking.call("unknown")).rejects.toThrow("no such request: unknown");
  // Either side asks.
  await expect(answering.call("double")).rejects.toThrow("no such request");
  const waiting = asking.call("never");
  asking.close();
  await expect(waiting).rejects.toThrow("closed");
  expect(asking.isClosed()).toBe(true);
  await expect(asking.call("double", { n: 1 })).rejects.toThrow("closed");
});

test("a worker runs a command and reads and writes files, under its root only", async () => {
  const root = join(tmp, "confined");
  mkdirSync(join(root, "change"), { recursive: true });
  const { server } = serverAndWorker(root);
  const file = join(root, "change", "notes", "a.txt");
  await server.call("fs.write", { path: file, content: Buffer.from("héllo").toString("base64") });
  expect(readFileSync(file, "utf8")).toBe("héllo");
  const read = (await server.call("fs.read", { path: file })) as { content: string };
  expect(Buffer.from(read.content, "base64").toString("utf8")).toBe("héllo");
  expect(await server.call("fs.list", { path: join(root, "change") })).toEqual([
    { name: "notes", kind: "directory" },
  ]);
  expect(await server.call("fs.stat", { path: join(root, "nothing") })).toEqual({ exists: false });

  const ran = (await server.call("exec", {
    file: "sh",
    args: ["-c", "cat; echo err >&2; exit 3"],
    cwd: join(root, "change"),
    stdin: Buffer.from("in").toString("base64"),
  })) as RemoteExecResult;
  expect(ran).toEqual({ exitCode: 3, stdout: Buffer.from("in").toString("base64"), stderr: "err\n" });

  // Nothing outside the root, whatever the path is spelled like.
  for (const path of [tmp, join(root, "..", "elsewhere"), "/etc/passwd"]) {
    await expect(server.call("fs.read", { path })).rejects.toThrow("outside this worker's root");
    await expect(server.call("exec", { file: "true", cwd: path })).rejects.toThrow(
      "outside this worker's root",
    );
  }
  await expect(server.call("fs.remove", { path: root })).rejects.toThrow("not removed");

  // Nor through a link in a checkout that leads out of it: to read, to write, or to make a file.
  const secret = join(tmp, "secret.txt");
  writeFileSync(secret, "secret");
  symlinkSync(secret, join(root, "change", "leak"));
  symlinkSync(tmp, join(root, "change", "out"));
  for (const path of [join(root, "change", "leak"), join(root, "change", "out", "secret.txt")]) {
    await expect(server.call("fs.read", { path })).rejects.toThrow("outside this worker's root");
    await expect(server.call("fs.stat", { path })).rejects.toThrow("outside this worker's root");
    await expect(server.call("fs.write", { path, content: "" })).rejects.toThrow(
      "outside this worker's root",
    );
  }
  await expect(
    server.call("fs.write", { path: join(root, "change", "out", "new", "made.txt"), content: "" }),
  ).rejects.toThrow("outside this worker's root");
  expect(readFileSync(secret, "utf8")).toBe("secret");
  expect(existsSync(join(tmp, "new"))).toBe(false);
  // Nor through a link whose target is not there yet: writing it would make the target.
  const unborn = join(tmp, "unborn.txt");
  symlinkSync(unborn, join(root, "change", "dangling"));
  for (const path of [join(root, "change", "dangling"), join(root, "change", "dangling", "below.txt")]) {
    await expect(server.call("fs.write", { path, content: "" })).rejects.toThrow("leads nowhere");
    await expect(server.call("fs.mkdir", { path })).rejects.toThrow("leads nowhere");
  }
  await expect(
    server.call("fs.rename", { from: file, to: join(root, "change", "dangling") }),
  ).rejects.toThrow("leads nowhere");
  expect(existsSync(unborn)).toBe(false);
  expect(readFileSync(file, "utf8")).toBe("héllo");
  // A link that stays inside is a file like any other.
  symlinkSync(file, join(root, "change", "inside"));
  const through = (await server.call("fs.read", { path: join(root, "change", "inside") })) as {
    content: string;
  };
  expect(Buffer.from(through.content, "base64").toString("utf8")).toBe("héllo");

  // An archive names only what is in its directory, and a checkout is never unpacked as the root.
  for (const names of [["../secret.txt"], ["/etc/passwd"], ["--checkpoint-action=exec=id"]]) {
    await expect(
      server.call(
        "archive.pack",
        { dir: join(root, "change"), content: { kind: "files", names } },
        {
          receive: () => undefined,
        },
      ),
    ).rejects.toThrow("not a name inside the directory");
  }
  await expect(
    server.call(
      "archive.unpack",
      { dir: root, content: { kind: "checkout" } },
      { send: (async function* () {})() },
    ),
  ).rejects.toThrow("outside this worker's root");
});

test("a file written with a mode has it whatever the umask is, and replaces the old one whole", async () => {
  const root = join(tmp, "modes");
  mkdirSync(root, { recursive: true });
  const { server } = serverAndWorker(root);
  const file = join(root, "agents", "login.json");
  const write = (content: string): Promise<unknown> =>
    server.call("fs.write", { path: file, content: Buffer.from(content).toString("base64"), mode: 0o600 });
  const before = process.umask(0o022);
  try {
    await write("first");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // One that others could read is narrowed, not written into as it is.
    chmodSync(file, 0o644);
    await write("second");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  } finally {
    process.umask(before);
  }
  expect(readFileSync(file, "utf8")).toBe("second");
  expect(readdirSync(join(root, "agents"))).toEqual(["login.json"]);
});

test("a directory is received as it is packed, and one cut short fails with the reason", async () => {
  const root = join(tmp, "received-from");
  mkdirSync(join(root, "sessions"), { recursive: true });
  writeFileSync(join(root, "sessions", "one.jsonl"), "x".repeat(300_000));
  const { server } = serverAndWorker(root);
  const to = join(tmp, "received-to");
  await receiveDirectory(to, { kind: "files" }, (take) =>
    server.call("archive.pack", { dir: root, content: { kind: "files" } }, { receive: take }),
  );
  expect(readFileSync(join(to, "sessions", "one.jsonl"), "utf8")).toHaveLength(300_000);
  await expect(
    receiveDirectory(join(tmp, "received-cut"), { kind: "files" }, async (take) => {
      take(new Uint8Array(10));
      throw new Error("the worker went away");
    }),
  ).rejects.toThrow("the worker went away");
});

test("a checkout travels as git sees it: tracked, untracked and .git, never what is ignored", async () => {
  const source = aCheckout("source");
  const root = join(tmp, "worker-root");
  mkdirSync(root, { recursive: true });
  const { server } = serverAndWorker(root);
  const there = join(root, "change", "repo");
  async function* packed(dir: string): AsyncIterable<Uint8Array> {
    const chunks: Uint8Array[] = [];
    await packDirectory(dir, { kind: "checkout" }, async (chunk) => void chunks.push(chunk));
    yield* chunks;
  }
  await server.call(
    "archive.unpack",
    { dir: there, content: { kind: "checkout" } },
    { send: packed(source) },
  );
  expect(readFileSync(join(there, "src", "kept.txt"), "utf8")).toBe("tracked\n");
  expect(readFileSync(join(there, "new file.txt"), "utf8")).toBe("untracked\n");
  expect(existsSync(join(there, "build"))).toBe(false);
  expect(existsSync(join(there, "gone.txt"))).toBe(false);
  // It is the same repository: the deletion is a change there too.
  expect(git(there, "status", "--porcelain")).toBe(' D gone.txt\n?? "new file.txt"\n');

  // Work there: a commit, a file removed, build output of its own.
  writeFileSync(join(there, "src", "kept.txt"), "edited on the worker\n");
  git(there, "commit", "-q", "-am", "on the worker");
  rmSync(join(there, "new file.txt"));
  mkdirSync(join(there, "build"));
  writeFileSync(join(there, "build", "theirs.bin"), "the worker's own\n");

  // And back: the source keeps its own ignored files and loses what was removed there.
  const received: Uint8Array[] = [];
  await server.call(
    "archive.pack",
    { dir: there, content: { kind: "checkout" } },
    { receive: (chunk) => void received.push(chunk) },
  );
  await unpackDirectory(
    source,
    { kind: "checkout" },
    (async function* () {
      yield* received;
    })(),
  );
  expect(readFileSync(join(source, "src", "kept.txt"), "utf8")).toBe("edited on the worker\n");
  expect(existsSync(join(source, "new file.txt"))).toBe(false);
  expect(readFileSync(join(source, "build", "out.bin"), "utf8")).toBe("ignored\n");
  expect(existsSync(join(source, "build", "theirs.bin"))).toBe(false);
  expect(git(source, "log", "--format=%s", "-1")).toBe("on the worker\n");
});

test.skipIf(process.platform !== "darwin")(
  "a file's extended attributes on macOS do not travel as a file of their own",
  async () => {
    const source = aCheckout("attributes");
    execFileSync("xattr", ["-w", "com.example.note", "x", join(source, "src", "kept.txt")]);
    const there = join(tmp, "attributes-there");
    await receiveDirectory(there, { kind: "checkout" }, (take) =>
      packDirectory(source, { kind: "checkout" }, async (chunk) => take(chunk)),
    );
    // Read as the archive's own names: `tar` on macOS folds the extra file back in as it unpacks.
    const chunks: Uint8Array[] = [];
    await packDirectory(source, { kind: "checkout" }, async (chunk) => void chunks.push(chunk));
    expect(Buffer.concat(chunks).includes("._kept.txt")).toBe(false);
    expect(readFileSync(join(there, "src", "kept.txt"), "utf8")).toBe("tracked\n");
  },
);

test("an archive that does not arrive whole fails the unpacking, and says why", async () => {
  const root = join(tmp, "broken-root");
  mkdirSync(root, { recursive: true });
  const { server } = serverAndWorker(root);
  async function* failing(): AsyncIterable<Uint8Array> {
    yield new Uint8Array([1, 2, 3]);
    throw new Error("the copy was cut off");
  }
  await expect(
    server.call("archive.unpack", { dir: join(root, "x"), content: { kind: "files" } }, { send: failing() }),
  ).rejects.toThrow("the copy was cut off");
});

test("a checkout whose archive is cut short stays as it was, and nothing is left beside it", async () => {
  const source = join(tmp, "cut-source");
  const target = join(tmp, "cut-target");
  for (const dir of [source, target]) {
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
  }
  writeFileSync(join(source, "new.txt"), "new\n");
  writeFileSync(join(target, "kept.txt"), "kept\n");
  const whole: Uint8Array[] = [];
  await packDirectory(source, { kind: "checkout" }, async (chunk) => void whole.push(chunk));
  async function* cut(): AsyncIterable<Uint8Array> {
    yield whole[0]!.subarray(0, 600);
    throw new Error("the copy was cut off");
  }
  await expect(unpackDirectory(target, { kind: "checkout" }, cut())).rejects.toThrow("the copy was cut off");
  expect(readFileSync(join(target, "kept.txt"), "utf8")).toBe("kept\n");
  expect(existsSync(join(target, "new.txt"))).toBe(false);
  expect(existsSync(join(target, ".git"))).toBe(true);
  expect(readdirSync(tmp).filter((name) => name.startsWith("cut-target"))).toEqual(["cut-target"]);
});
