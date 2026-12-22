/**
 * A directory as a stream of bytes, to move it between a server and a worker: a tar archive made
 * and read by the machine's own `tar`.
 *
 * A **checkout** is moved as git sees it: every tracked file, every untracked file git does not
 * ignore, and `.git` whole. Ignored files (build output, installed dependencies) never travel:
 * they belong to the machine that made them. So unpacking a checkout removes what the place held
 * of those same kinds first and leaves its ignored files alone.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import { chunkQueue } from "./chunks.ts";

/** What is packed: a checkout as git sees it, or the files named (every file when none is). */
export type ArchiveContent =
  { readonly kind: "checkout" } | { readonly kind: "files"; readonly names?: readonly string[] };

const run = (file: string, args: readonly string[], cwd: string): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { cwd, encoding: "buffer", maxBuffer: 256 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error === null
          ? resolve(stdout)
          : reject(new Error(`${file} ${args[0] ?? ""}: ${stderr.toString("utf8").trim() || error.message}`)),
    );
  });

/** The files of a checkout that travel, relative to it: tracked and untracked-not-ignored, that
 * are there. A tracked file that was deleted is in the index and not on disk. */
const checkoutFiles = async (dir: string): Promise<string[]> => {
  const listed = await run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], dir);
  const names = [
    ...new Set(
      listed
        .toString("utf8")
        .split("\0")
        .filter((name) => name !== ""),
    ),
  ];
  const present = await Promise.all(
    names.map((name) =>
      lstat(join(dir, name)).then(
        () => name,
        () => undefined,
      ),
    ),
  );
  return present.filter((name): name is string => name !== undefined);
};

/** Pack `dir` and hand each piece of the archive to `write`, in order. */
export const packDirectory = async (
  dir: string,
  content: ArchiveContent,
  write: (chunk: Uint8Array) => Promise<void>,
): Promise<void> => {
  const names =
    content.kind === "checkout"
      ? [...(await checkoutFiles(dir)), ...(existsSync(join(dir, ".git")) ? [".git"] : [])]
      : content.names === undefined
        ? ["."]
        : content.names.filter((name) => existsSync(join(dir, name)));
  // Named on its input, NUL-separated: a file's name is whatever git allows.
  const tar = spawn("tar", ["-cf", "-", "--null", "-T", "-"], {
    cwd: dir,
    stdio: ["pipe", "pipe", "pipe"],
    // On macOS `tar` packs a file's extended attributes as a file beside it (`._name`), which any other
    // machine unpacks as a file of the checkout. This tells it not to; no other `tar` reads it.
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  let stderr = "";
  tar.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  const ended = new Promise<void>((resolve, reject) => {
    tar.on("error", reject);
    tar.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`packing ${dir}: ${stderr.trim() || `tar exited ${code}`}`)),
    );
  });
  tar.stdin.on("error", () => undefined);
  tar.stdin.end(names.length === 0 ? "" : `${names.join("\0")}\0`);
  for await (const chunk of tar.stdout) await write(chunk as Buffer);
  await ended;
};

/** Unpack an archive into `dir`. A checkout's place is first emptied of what a checkout archive
 * carries (git's files and `.git`), so a file deleted where it came from is gone here too, and
 * what git ignores here stays. */
const extract = async (dir: string, chunks: AsyncIterable<Uint8Array>): Promise<void> => {
  await mkdir(dir, { recursive: true });
  const tar = spawn("tar", ["-xf", "-"], { cwd: dir, stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  tar.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  const ended = new Promise<void>((resolve, reject) => {
    tar.on("error", reject);
    tar.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`unpacking into ${dir}: ${stderr.trim() || `tar exited ${code}`}`)),
    );
  });
  let broken: Error | undefined;
  tar.stdin.on("error", (error) => (broken = error));
  try {
    for await (const chunk of chunks) {
      if (broken !== undefined) break;
      if (!tar.stdin.write(chunk)) await new Promise<void>((resolve) => tar.stdin.once("drain", resolve));
    }
    tar.stdin.end();
  } catch (error) {
    // The archive did not arrive whole: what tar wrote so far is a partial copy, and says so.
    tar.kill();
    await ended.catch(() => undefined);
    throw error;
  }
  await ended;
};

/** Move everything in `from` into `to`, entry by entry: a folder both have is gone into, anything
 * else replaces what is there. What only `to` has stays. */
const moveInto = async (from: string, to: string): Promise<void> => {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    const there = await lstat(target).catch(() => undefined);
    if (entry.isDirectory() && there?.isDirectory() === true) {
      await moveInto(source, target);
      continue;
    }
    if (there !== undefined) await rm(target, { force: true, recursive: true });
    await rename(source, target);
  }
};

/** Unpack an archive into `dir`. A checkout replaces what git sees there (its files and `.git`)
 * and leaves what git ignores. It arrives whole in a directory beside `dir` first, so an archive
 * cut short leaves the checkout as it was. */
export const unpackDirectory = async (
  dir: string,
  content: ArchiveContent,
  chunks: AsyncIterable<Uint8Array>,
): Promise<void> => {
  if (content.kind !== "checkout") return extract(dir, chunks);
  const incoming = `${dir}.incoming-${process.pid}-${Date.now()}`;
  try {
    await extract(incoming, chunks);
    if (existsSync(join(dir, ".git"))) {
      const before = await checkoutFiles(dir).catch(() => []);
      await Promise.all(before.map((name) => rm(join(dir, name), { force: true, recursive: true })));
      await rm(join(dir, ".git"), { force: true, recursive: true });
    }
    await moveInto(incoming, dir);
  } finally {
    await rm(incoming, { force: true, recursive: true });
  }
};

/** Pack `dir` as a stream of the archive's pieces, for a reader that takes them as they come. */
export const packedDirectory = (dir: string, content: ArchiveContent): AsyncIterable<Uint8Array> => ({
  async *[Symbol.asyncIterator]() {
    const held: Uint8Array[] = [];
    let wake: (() => void) | undefined;
    let done = false;
    let failure: unknown;
    const packing = packDirectory(dir, content, async (chunk) => {
      held.push(chunk);
      wake?.();
    }).then(
      () => {
        done = true;
      },
      (error: unknown) => {
        failure = error ?? new Error("packing failed");
      },
    );
    void packing.finally(() => wake?.());
    for (;;) {
      const next = held.shift();
      if (next !== undefined) yield next;
      else if (failure !== undefined) throw failure;
      else if (done) return;
      else await new Promise<void>((resolve) => (wake = resolve));
    }
  },
});

/** Unpack into `dir` the archive that `pack` writes, as it arrives: never held whole. Both are
 * waited for: an archive cut short fails the unpacking, not only what was sending it. */
export const receiveDirectory = async (
  dir: string,
  content: ArchiveContent,
  pack: (take: (chunk: Uint8Array) => void) => Promise<unknown>,
): Promise<void> => {
  const incoming = chunkQueue();
  await Promise.all([
    pack(incoming.push).then(
      () => incoming.end(),
      (error: unknown) => {
        incoming.end(error instanceof Error ? error : new Error(String(error)));
        throw error;
      },
    ),
    unpackDirectory(dir, content, incoming.chunks),
  ]);
};
