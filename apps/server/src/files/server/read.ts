/**
 * The file API's reading operations over one resolved root — list a directory, list every file
 * (quick open), read — and the editor's save, against the revision it read. Confinement is
 * `confine.ts`'s; what each root is and allows is `roots.ts`'s.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { Effect } from "effect";
import { ConflictError, NotFoundError, type BadRequestError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import type { FileContent, FileList, FileRootRef, TreeEntry, TreeListing } from "@corvi/contracts/files";
import { Repositories } from "@corvi/repositories";
import { Bus } from "../../integrations/api/capabilities.ts";
import { repositoriesOverShell } from "../../change/lifecycle-layer.ts";
import { textRevision, writeAtomic } from "../../capabilities/files.ts";
import {
  badRequest,
  io,
  placeIn,
  isShelf,
  relativeInside,
  resolveInside,
  storeOwned,
  type FileError,
} from "./confine.ts";
import { builtinFiles, builtinPart, checkoutOf, resolveRoot, type ResolvedRoot } from "./roots.ts";
import { type Needs, awayPlace, writable, gitError } from "./common.ts";
import { workerFiles } from "@corvi/terminals/node/workers";
import type { RemotePlace } from "../../workers/server/homes.ts";

/** The largest text file a viewer is given: past it, a file is a log or generated output. */
export const TEXT_LIMIT = 1024 * 1024;

/** The largest image the page is sent, base64 in JSON. */
export const IMAGE_LIMIT = 10 * 1024 * 1024;

/** The most paths quick open is sent for one root. */
export const QUICK_OPEN_LIMIT = 50_000;

/** The images a browser draws, by extension. */
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
};
/** Every file of the change's checkout under `under`, as git lists it. */
const gitFiles = (
  root: ResolvedRoot,
  under: string,
): Effect.Effect<readonly string[], BadRequestError, Needs> =>
  Effect.gen(function* () {
    if (root.ref._tag !== "checkout" || root.change === undefined) return [];
    const worktree = yield* checkoutOf(root.change, root.ref.repo);
    return yield* (yield* Repositories)
      .listFiles({ directory: AbsolutePath.make(worktree), under })
      .pipe(Effect.mapError(gitError));
  }).pipe(Effect.provide(repositoriesOverShell));

/** One directory level from the files under it: each file directly in it, and each subdirectory
 * that has a file somewhere below — directories first, then files, by name. */
export const levelOf = (files: readonly string[], dir: string): TreeEntry[] => {
  const prefix = dir === "" ? "" : `${dir}/`;
  const directories = new Set<string>();
  const leaves: string[] = [];
  for (const file of files) {
    if (!file.startsWith(prefix)) continue;
    const rest = file.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash === -1) leaves.push(rest);
    else directories.add(rest.slice(0, slash));
  }
  const byName = (a: string, b: string): number => a.localeCompare(b);
  return [
    ...[...directories]
      .sort(byName)
      .map((name) => ({ name, path: `${prefix}${name}`, kind: "directory" as const })),
    ...leaves.sort(byName).map((name) => ({ name, path: `${prefix}${name}`, kind: "file" as const })),
  ];
};

/** The entries of one folder on disk, each with where it really is. A symlink is listed as what it
 * points at, provided that is inside the root and not fenced: a link out, or one that points
 * nowhere, is left out. */
const folderLevel = (
  root: ResolvedRoot,
  target: string,
  relative: string,
): Effect.Effect<readonly { readonly entry: TreeEntry; readonly where: string }[], FileError> =>
  Effect.gen(function* () {
    const names = yield* io(relative || "the folder", () => readdir(target));
    const prefix = relative === "" ? "" : `${relative}/`;
    const directories: { entry: TreeEntry; where: string }[] = [];
    const files: { entry: TreeEntry; where: string }[] = [];
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      if (name === ".git") continue;
      const path = `${prefix}${name}`;
      const where = yield* Effect.promise(() => realpath(join(target, name)).catch(() => undefined));
      if (where === undefined || typeof placeIn(root, where) !== "string") continue;
      const info = yield* Effect.promise(() => stat(where).catch(() => undefined));
      if (info?.isDirectory()) directories.push({ entry: { name, path, kind: "directory" }, where });
      else if (info?.isFile()) files.push({ entry: { name, path, kind: "file" }, where });
    }
    return [...directories, ...files];
  });

/** One directory of a resolved root. A workspace with no files yet has no folder: its root is
 * empty, not missing. */
const listIn = (root: ResolvedRoot, dir: string): Effect.Effect<readonly TreeEntry[], FileError, Needs> =>
  Effect.gen(function* () {
    if (root.listing === "git") return levelOf(yield* gitFiles(root, dir), dir);
    const { target } = yield* resolveInside(root, dir);
    return (yield* folderLevel(root, target, dir)).map(({ entry }) => entry);
  }).pipe(
    Effect.catchTag("NotFoundError", (error) =>
      root.ref._tag === "workspace" && dir === "" ? Effect.succeed([]) : Effect.fail(error),
    ),
  );

/** One directory of a root. */
export const listDirectory = (ref: FileRootRef, dir: string): Effect.Effect<TreeListing, FileError, Needs> =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(ref);
    const relative = yield* relativeInside(dir);
    if (ref._tag !== "builtin") return { entries: yield* listIn(root, relative) };
    if (relative !== "") return yield* new NotFoundError({ message: `${relative} is not there` });
    return {
      entries: (yield* builtinFiles()).map(({ name }) => ({ name, path: name, kind: "file" as const })),
    };
  });

/** Every file of a disk root, by the listing's rules, folder by folder. A folder reached twice
 * through links is walked once, and the walk stops a little past the limit. */
const diskFiles = (root: ResolvedRoot, limit: number): Effect.Effect<readonly string[], FileError> =>
  Effect.gen(function* () {
    const files: string[] = [];
    const seen = new Set<string>([root.directory]);
    const pending: { readonly target: string; readonly relative: string }[] = [
      { target: root.directory, relative: "" },
    ];
    while (pending.length > 0 && files.length <= limit) {
      const { target, relative } = pending.shift()!;
      // A folder that went away while it was walked is not an error: it is just not there.
      const level = yield* folderLevel(root, target, relative).pipe(
        Effect.catchTag("NotFoundError", () => Effect.succeed([])),
      );
      for (const { entry, where } of level) {
        if (entry.kind === "file") files.push(entry.path);
        else if (!seen.has(where)) {
          seen.add(where);
          pending.push({ target: where, relative: entry.path });
        }
      }
    }
    return files;
  });

/** Every browsable file of a root, for quick open: what the tree shows, every folder opened. */
export const listAllFiles = (
  ref: FileRootRef,
  limit: number = QUICK_OPEN_LIMIT,
): Effect.Effect<FileList, FileError, Needs> =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(ref);
    const all: string[] = [];
    if (ref._tag === "builtin") all.push(...(yield* builtinFiles()).map(({ name }) => name));
    else if (root.listing === "git") all.push(...(yield* gitFiles(root, "")));
    else all.push(...(yield* diskFiles(root, limit)));
    const files = all.sort((a, b) => a.localeCompare(b));
    return files.length > limit
      ? { files: files.slice(0, limit), truncated: true }
      : { files, truncated: false };
  });

/** Whether bytes read as text: valid UTF-8 with no NUL in it, which is what git itself takes a
 * binary file to have. */
const decodeText = (bytes: Uint8Array): string | undefined => {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

/** The root and path a request means, the builtin root's path taken to the folder it lives in. */
const locate = (
  ref: FileRootRef,
  file: string,
): Effect.Effect<{ readonly root: ResolvedRoot; readonly relative: string }, FileError, Needs> =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(ref);
    const relative = yield* relativeInside(file);
    if (ref._tag !== "builtin") return { root, relative };
    const part = yield* builtinPart(root, relative);
    return { root: part.root, relative: part.relative };
  });

/** The three things reading and saving a file ask of a disk: this machine's, or a worker's where
 * the checkout is (`../../workers/server/homes.ts`). */
type Disk = {
  readonly stat: (path: string) => Promise<{ isFile: boolean; size: number; mode: number }>;
  readonly read: (path: string) => Promise<Buffer>;
  readonly write: (path: string, text: string, mode: number) => Promise<void>;
};

const HERE: Disk = {
  stat: async (path) => {
    const info = await stat(path);
    return { isFile: info.isFile(), size: info.size, mode: info.mode };
  },
  read: (path) => readFile(path),
  // Atomically, to where the path really is, with the file's own mode.
  write: (path, text, mode) => writeAtomic(path, text, { mode: mode & 0o7777 }),
};

const notThere = (): Error => Object.assign(new Error("not there"), { code: "ENOENT" });

const onWorker = (place: RemotePlace): Disk => {
  const call = (type: string, params: Record<string, unknown>): Promise<unknown> =>
    workerFiles(place.home.worker).call(type, params);
  return {
    stat: async (path) => {
      const found = (await call("fs.stat", { path })) as { exists: boolean; kind?: string; size?: number };
      if (!found.exists) throw notThere();
      return { isFile: found.kind === "file", size: found.size ?? 0, mode: 0 };
    },
    read: async (path) =>
      Buffer.from(((await call("fs.read", { path })) as { content: string }).content, "base64"),
    // The worker writes over the file in place, so its mode stands.
    write: async (path, text) => {
      await call("fs.write", { path, content: Buffer.from(text, "utf8").toString("base64") });
    },
  };
};

/** One file of a root, as a viewer shows it: text with its revision, an image, or a description
 * of what it is when it is neither or too large. */
export const readFileOf = (ref: FileRootRef, file: string): Effect.Effect<FileContent, FileError, Needs> =>
  Effect.gen(function* () {
    const { root, relative } = yield* locate(ref, file);
    const away = awayPlace(root, relative);
    const target = away === undefined ? (yield* resolveInside(root, relative)).target : away.path;
    const disk = away === undefined ? HERE : onWorker(away);
    const info = yield* io(file, () => disk.stat(target));
    if (!info.isFile) return yield* badRequest(`${file} is not a file`);
    const bytes = info.size;
    const mime = IMAGE_TYPES[extname(target).toLowerCase()];
    if (mime) {
      if (bytes > IMAGE_LIMIT) return { _tag: "TooLarge", bytes, limit: IMAGE_LIMIT } as const;
      const data = yield* io(file, () => disk.read(target));
      return { _tag: "Image", mime, base64: data.toString("base64"), bytes } as const;
    }
    if (bytes > TEXT_LIMIT) return { _tag: "TooLarge", bytes, limit: TEXT_LIMIT } as const;
    const text = decodeText(yield* io(file, () => disk.read(target)));
    if (text === undefined) return { _tag: "Binary", bytes } as const;
    return { _tag: "Text", text, revision: textRevision(text), bytes } as const;
  });

/**
 * Save a text file of a root, against the revision it was read at. Only a text file that is there
 * — one a viewer could have opened — is written: a save does not make files or write over a
 * binary. A file that changed since it was read is refused with a conflict rather than
 * overwritten: an agent may be writing the same file. The revision is the one the plan's own route
 * uses, so `PLAN.md` saved here and there agree.
 *
 * Written atomically to where the path really is, so a symlink keeps pointing where it did, and
 * with the file's own mode, so an executable script stays executable.
 */
export const saveFile = (
  ref: FileRootRef,
  body: { readonly file: string; readonly text: string; readonly baseRevision?: string | undefined },
): Effect.Effect<{ readonly revision: string }, FileError | ConflictError, Needs | Bus> =>
  Effect.gen(function* () {
    const root = yield* writable(ref, { away: true });
    const relative = yield* relativeInside(body.file);
    const away = awayPlace(root, relative);
    const disk = away === undefined ? HERE : onWorker(away);
    const { target, inside } =
      away === undefined ? yield* resolveInside(root, relative) : { target: away.path, inside: relative };
    if (storeOwned(root, inside)) {
      return yield* badRequest(`${relative} is the change's own record: it is read-only here`);
    }
    if (isShelf(root, inside)) {
      return yield* badRequest(`${relative}: the change's shelves are managed from the Shelves list`);
    }
    const info = yield* io(relative, () => disk.stat(target));
    if (!info.isFile) return yield* badRequest(`${relative} is not a file`);
    if (info.size > TEXT_LIMIT || IMAGE_TYPES[extname(target).toLowerCase()]) {
      return yield* badRequest(`${relative} is not a text file the editor opens`);
    }
    const current = decodeText(yield* io(relative, () => disk.read(target)));
    if (current === undefined) return yield* badRequest(`${relative} is not a text file the editor opens`);
    if (body.baseRevision !== undefined && textRevision(current) !== body.baseRevision) {
      return yield* new ConflictError({ message: `${relative} changed on disk: reload it before saving` });
    }
    yield* io(relative, () => disk.write(target, body.text, info.mode));
    yield* (yield* Bus).announce("changes");
    return { revision: textRevision(body.text) };
  });
