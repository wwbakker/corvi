/**
 * What a worker on another machine does for its server besides holding sessions: it runs a
 * command in a checkout it is the home of (git, for the review), reads and writes files there, and
 * packs and unpacks a directory when a checkout is handed over.
 *
 * Every path is the worker's own and has to be under its root: the server asks about the changes
 * it placed here, never about the rest of the machine.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { packDirectory, unpackDirectory, type ArchiveContent } from "./archive.ts";
import type { RpcHandler } from "./rpc.ts";

const text = (value: unknown, name: string): string => {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  return value;
};

/** A name in the directory being packed: never a way out of it. */
const nameInside = (value: unknown): string => {
  const name = text(value, "a name");
  if (isAbsolute(name) || name.split(/[\\/]/).includes("..") || name.startsWith("-"))
    throw new Error(`not a name inside the directory: ${name}`);
  return name;
};

const contentOf = (value: unknown): ArchiveContent => {
  const content = value as { kind?: unknown; names?: unknown } | undefined;
  if (content?.kind === "checkout") return { kind: "checkout" };
  if (content?.kind === "files")
    return Array.isArray(content.names)
      ? { kind: "files", names: content.names.map(nameInside) }
      : { kind: "files" };
  throw new Error("content must be a checkout or files");
};

/** What one entry of a directory is, as `fs.list` answers it. */
export type RemoteEntry = { readonly name: string; readonly kind: "file" | "directory" | "other" };

/** What `exec` answers. */
export type RemoteExecResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

/** The requests a worker answers, confined to `root`. */
export const workerService = (root: string): Readonly<Record<string, RpcHandler>> => {
  const top = resolve(root);
  /** Where a path really is: its nearest existing ancestor resolved, the rest appended. */
  const really = async (path: string): Promise<string> => {
    const found = await realpath(path).catch(() => undefined);
    if (found !== undefined) return found;
    // A link that leads nowhere yet is not "a file that is not there": writing it would make its
    // target, wherever that is.
    if ((await lstat(path).catch(() => undefined))?.isSymbolicLink() === true)
      throw new Error(`a link that leads nowhere is not followed: ${path}`);
    const parent = dirname(path);
    return parent === path ? path : join(await really(parent), basename(path));
  };
  /** The path, when it is the root or under it, by name and where it really is: a link that
   * leads out of the root is outside it. `strictly` leaves the root itself out. */
  const within = async (value: unknown, name: string, strictly = false): Promise<string> => {
    const path = resolve(text(value, name));
    const outside = (from: string, to: string): boolean => {
      const rel = relative(from, to);
      return rel.startsWith("..") || isAbsolute(rel) || (strictly && rel === "");
    };
    if (outside(top, path) || outside(await really(top), await really(path)))
      throw new Error(`${name} is outside this worker's root: ${path}`);
    return path;
  };

  return {
    /** Run a program in a directory and answer what it printed. The output is base64: git prints
     * bytes, not text. */
    exec: async (params) => {
      const cwd = await within(params.cwd, "cwd");
      return new Promise<RemoteExecResult>((done, fail) => {
        const args = Array.isArray(params.args) ? params.args.map((arg) => String(arg)) : [];
        const env: NodeJS.ProcessEnv = { ...process.env };
        // Taken out before `env` is laid over it, as for a session.
        if (Array.isArray(params.unset)) for (const name of params.unset) delete env[String(name)];
        Object.assign(env, params.env);
        const child = execFile(
          text(params.file, "file"),
          args,
          {
            cwd,
            encoding: "buffer",
            maxBuffer: 256 * 1024 * 1024,
            ...(typeof params.timeoutMs === "number" ? { timeout: params.timeoutMs } : {}),
            env,
          },
          (error, stdout, stderr) => {
            const code = error === null ? 0 : typeof error.code === "number" ? error.code : undefined;
            if (code === undefined) return fail(new Error(error?.message ?? "the command did not run"));
            done({ exitCode: code, stdout: stdout.toString("base64"), stderr: stderr.toString("utf8") });
          },
        );
        // A program that ends without reading what it was given is judged by its exit code.
        child.stdin?.on("error", () => undefined);
        if (typeof params.stdin === "string") child.stdin?.end(Buffer.from(params.stdin, "base64"));
        else child.stdin?.end();
      });
    },
    "fs.stat": async (params) => {
      const found = await stat(await within(params.path, "path")).catch(() => undefined);
      if (found === undefined) return { exists: false };
      return {
        exists: true,
        kind: found.isDirectory() ? "directory" : found.isFile() ? "file" : "other",
        size: found.size,
        modifiedMs: found.mtimeMs,
      };
    },
    "fs.list": async (params): Promise<RemoteEntry[]> =>
      (await readdir(await within(params.path, "path"), { withFileTypes: true })).map((entry) => ({
        name: entry.name,
        kind: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other",
      })),
    "fs.read": async (params) => ({
      content: (await readFile(await within(params.path, "path"))).toString("base64"),
    }),
    /** With `mode`, the file has exactly that mode from its first byte, and a reader sees the old
     * file or the new one whole: a login is written this way. */
    "fs.write": async (params) => {
      const path = await within(params.path, "path");
      const content = Buffer.from(text(params.content, "content"), "base64");
      await mkdir(dirname(path), { recursive: true });
      if (typeof params.mode !== "number") {
        await writeFile(path, content);
        return {};
      }
      const target = await really(path);
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, content, { mode: 0o600, flag: "wx" });
        await chmod(temporary, params.mode & 0o777);
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
      return {};
    },
    "fs.mkdir": async (params) => {
      await mkdir(await within(params.path, "path"), { recursive: true });
      return {};
    },
    "fs.remove": async (params) => {
      const path = await within(params.path, "path");
      if (path === top) throw new Error("the worker's root is not removed");
      await rm(path, { recursive: true, force: true });
      return {};
    },
    "fs.rename": async (params) => {
      const to = await within(params.to, "to");
      await mkdir(dirname(to), { recursive: true });
      await rename(await within(params.from, "from"), to);
      return {};
    },
    "archive.pack": async (params, streams) => {
      await packDirectory(await within(params.dir, "dir"), contentOf(params.content), streams.write);
      return {};
    },
    "archive.unpack": async (params, streams) => {
      await unpackDirectory(
        await within(params.dir, "dir", true),
        contentOf(params.content),
        streams.incoming,
      );
      return {};
    },
  };
};
