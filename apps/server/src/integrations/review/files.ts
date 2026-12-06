/**
 * The review tab's file browser: a tree, one file as the page shows it, and saving a text file
 * back — over one of two roots: a change's checkout of a repository, or the change's own folder
 * (its plan, its workflow, its record).
 *
 * In a checkout, which files exist is git's answer (`Repositories.listFiles`): tracked files and
 * untracked ones that are not ignored, so `node_modules`, build output and `.git` never appear.
 * The change folder is not a repository, so it is listed as it is on disk, without the checkouts
 * that live inside it — they are browsed under their repositories, through git, and the change
 * folder refuses to reach into them. Reading and writing is the server's own file system, which
 * is where both are: a remote workspace's changes are served by that workspace's own server.
 *
 * Every path arrives from the page relative to its root and is confined to it: an absolute path,
 * a `..` that climbs out, `.git`, and a symlink that resolves outside the root are all refused
 * before anything is read or written, and the tree does not list such a symlink. Every check is
 * made on where a path really is, symlinks resolved. The store's own records at the top of the
 * change folder (`change.json` and the other `*.json` there) are read-only here: the store writes
 * them under its own lock and revision.
 */
import { readdir, realpath, readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join, normalize, relative as relativeTo, sep } from "node:path";
import { Effect } from "effect";
import { BadRequestError, ConflictError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import type { FileContent, TreeEntry, TreeListing } from "@corvi/contracts/integrations/review";
import { Repositories } from "@corvi/repositories";
import { isFinished, type Change } from "@corvi/changes/record";
import { Bus, Changes } from "../api/capabilities.ts";
import { repositoriesOverShell } from "../../change/lifecycle-layer.ts";
import { textRevision, writeAtomic } from "../../capabilities/files.ts";

/** The largest text file the editor is given: past it, a file is a log or generated output, and
 * an editor over it is slower than useful. */
export const TEXT_LIMIT = 1024 * 1024;

/** The largest image the page is sent, base64 in JSON. */
export const IMAGE_LIMIT = 10 * 1024 * 1024;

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

type FileError = BadRequestError | NotFoundError | InternalError;

const badRequest = (message: string): BadRequestError => new BadRequestError({ message });

/** A file-system call, its failure said in the error taxonomy: a path that is not there is a 404,
 * a file where a folder was meant (or the other way round) or one this server may not touch is the
 * request's mistake, and anything else is ours. */
const io = <A>(what: string, work: () => Promise<A>): Effect.Effect<A, FileError> =>
  Effect.tryPromise({
    try: work,
    catch: (cause): FileError => {
      const code = (cause as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") return new NotFoundError({ message: `${what} is not there` });
      if (code === "ENOTDIR") return badRequest(`${what} is not a folder`);
      if (code === "EISDIR") return badRequest(`${what} is a folder`);
      if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
        return badRequest(`${what} may not be read or written here`);
      }
      return new InternalError({
        message: `${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
      });
    },
  });

/** What a tree, a read or a save is relative to: one repository's checkout, as the change names
 * the repository, or the change's own folder. */
export type Root = { readonly kind: "repository"; readonly repo: string } | { readonly kind: "change" };

/** A root as it really is: its directory with symlinks resolved, and the places inside it that
 * are not its to show — the change folder's checkouts, as paths relative to it. */
type ResolvedRoot = { readonly directory: string; readonly fenced: ReadonlySet<string> };

/** Where a directory really is; itself when it cannot be resolved. */
const real = (directory: string): Effect.Effect<string> =>
  Effect.promise(() => realpath(directory).catch(() => directory));

/** The change's checkout of `repo`, or a 400: the request named a repository this change does not
 * have checked out. */
const checkoutOf = (change: Change, repo: string): Effect.Effect<string, BadRequestError, Changes> =>
  Effect.gen(function* () {
    const changes = yield* Changes;
    const worktree = yield* changes.checkout(change, repo);
    if (!worktree) return yield* badRequest(`no worktree for ${change.branch} in ${repo}`);
    return worktree;
  });

/** The change's checkouts that live inside `folder`, as `/`-separated paths relative to it. A
 * checkout elsewhere — an in-place one, which the folder only links to — is not inside it. */
const checkoutsInside = (
  change: Change,
  folder: string,
): Effect.Effect<ReadonlySet<string>, never, Changes> =>
  Effect.gen(function* () {
    const changes = yield* Changes;
    const inside = new Set<string>();
    for (const spec of change.checkouts ?? []) {
      const worktree = yield* changes.checkout(change, spec.path);
      if (!worktree) continue;
      const path = relativeTo(folder, yield* real(worktree));
      if (path !== "" && !path.startsWith("..") && !isAbsolute(path)) inside.add(path.split(sep).join("/"));
    }
    return inside;
  });

/** The directory a root is, resolved, with what inside it is fenced off. */
const resolveRoot = (change: Change, root: Root): Effect.Effect<ResolvedRoot, BadRequestError, Changes> =>
  Effect.gen(function* () {
    if (root.kind === "repository") {
      return { directory: yield* real(yield* checkoutOf(change, root.repo)), fenced: new Set<string>() };
    }
    const folder = yield* (yield* Changes).directory(change);
    if (!folder) return yield* badRequest(`${change.id} has no folder`);
    const directory = yield* real(folder);
    return { directory, fenced: yield* checkoutsInside(change, directory) };
  });

/** A page-supplied relative path, normalised to `/`-separated form with no leading `./`, or a
 * refusal: absolute paths, climbing out with `..`, and anything inside `.git`. "" is the root. */
export const relativeInside = (path: string): Effect.Effect<string, BadRequestError> => {
  if (path === "" || path === ".") return Effect.succeed("");
  if (isAbsolute(path) || path.includes("\0"))
    return Effect.fail(badRequest(`not a path inside the folder: ${path}`));
  const parts = normalize(path)
    .split(sep)
    .filter((part) => part !== "" && part !== ".");
  if (parts[0] === "..") return Effect.fail(badRequest(`not a path inside the folder: ${path}`));
  if (parts.includes(".git"))
    return Effect.fail(badRequest("the repository's .git directory is not browsable"));
  return Effect.succeed(parts.join("/"));
};

/** Where a real path is inside a root — `/`-separated, "" for the root itself — or why it may
 * not be shown: outside the root, inside `.git`, or inside a checkout the change folder fences
 * off. */
const placeIn = (root: ResolvedRoot, target: string): string | BadRequestError => {
  if (target !== root.directory && !target.startsWith(root.directory + sep)) {
    return badRequest("it points outside its folder");
  }
  const inside = target
    .slice(root.directory.length + 1)
    .split(sep)
    .join("/");
  if (inside.split("/").includes(".git"))
    return badRequest("the repository's .git directory is not browsable");
  for (const checkout of root.fenced) {
    if (inside === checkout || inside.startsWith(`${checkout}/`)) {
      return badRequest("it is a checkout: browse it under its repository");
    }
  }
  return inside;
};

/** Where `relative` really is, symlinks resolved, and where that is inside the root — refused
 * when it is anywhere the root may not show; a path that is not there is a 404. */
const resolveInside = (
  root: ResolvedRoot,
  relative: string,
): Effect.Effect<{ readonly target: string; readonly inside: string }, FileError> =>
  Effect.gen(function* () {
    const target = yield* io(relative || "the folder", () => realpath(join(root.directory, relative)));
    const inside = placeIn(root, target);
    if (typeof inside !== "string") return yield* badRequest(`${relative}: ${inside.message}`);
    return { target, inside };
  });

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

/** One directory of a root: through git in a checkout, from the disk in the change folder. */
export const treeOf = (
  change: Change,
  root: Root,
  dir: string,
): Effect.Effect<TreeListing, FileError, Changes> =>
  root.kind === "repository" ? checkoutTreeOf(change, root.repo, dir) : changeFolderTreeOf(change, dir);

/** One directory of the change's checkout of `repo`, as git lists it. */
const checkoutTreeOf = (
  change: Change,
  repo: string,
  dir: string,
): Effect.Effect<TreeListing, BadRequestError, Changes> =>
  Effect.gen(function* () {
    const worktree = yield* checkoutOf(change, repo);
    const relative = yield* relativeInside(dir);
    const repositories = yield* Repositories;
    const files = yield* repositories
      .listFiles({ directory: AbsolutePath.make(worktree), under: relative })
      .pipe(
        Effect.mapError((error) =>
          badRequest(
            error._tag === "NotARepository" ? `${error.directory} is not a repository` : error.message,
          ),
        ),
      );
    return { entries: levelOf(files, relative) };
  }).pipe(Effect.provide(repositoriesOverShell));

/** One directory of the change folder as it is on disk, without `.git` and without the change's
 * checkouts — those are browsed under their repositories. A symlink is listed as what it points
 * at, provided that is inside the folder and not a checkout: the link an in-place checkout leaves
 * in the folder, and one that points nowhere, are left out. */
const changeFolderTreeOf = (change: Change, dir: string): Effect.Effect<TreeListing, FileError, Changes> =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(change, { kind: "change" });
    const relative = yield* relativeInside(dir);
    const { target } = yield* resolveInside(root, relative);
    const names = yield* io(relative || "the change folder", () => readdir(target));
    const prefix = relative === "" ? "" : `${relative}/`;
    const directories: TreeEntry[] = [];
    const files: TreeEntry[] = [];
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      const path = `${prefix}${name}`;
      const where = yield* Effect.promise(() => realpath(join(target, name)).catch(() => undefined));
      if (where === undefined || typeof placeIn(root, where) !== "string") continue;
      const info = yield* Effect.promise(() => stat(where).catch(() => undefined));
      if (info?.isDirectory()) directories.push({ name, path, kind: "directory" });
      else if (info?.isFile()) files.push({ name, path, kind: "file" });
    }
    return { entries: [...directories, ...files] };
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

/** One file of a root, as the page shows it: text with its revision, an image, or a description of
 * what it is when it is neither or too large. */
export const fileOf = (
  change: Change,
  root: Root,
  file: string,
): Effect.Effect<FileContent, FileError, Changes> =>
  Effect.gen(function* () {
    const resolved = yield* resolveRoot(change, root);
    const relative = yield* relativeInside(file);
    const { target } = yield* resolveInside(resolved, relative);
    const info = yield* io(relative, () => stat(target));
    if (!info.isFile()) return yield* badRequest(`${relative} is not a file`);
    const bytes = info.size;
    const mime = IMAGE_TYPES[extname(target).toLowerCase()];
    if (mime) {
      if (bytes > IMAGE_LIMIT) return { _tag: "TooLarge", bytes, limit: IMAGE_LIMIT } as const;
      const data = yield* io(relative, () => readFile(target));
      return { _tag: "Image", mime, base64: data.toString("base64"), bytes } as const;
    }
    if (bytes > TEXT_LIMIT) return { _tag: "TooLarge", bytes, limit: TEXT_LIMIT } as const;
    const text = decodeText(yield* io(relative, () => readFile(target)));
    if (text === undefined) return { _tag: "Binary", bytes } as const;
    return { _tag: "Text", text, revision: textRevision(text), bytes } as const;
  });

/** A file at the top of the change folder that the store owns: its record and its journals. */
const storeOwned = (root: Root, inside: string): boolean =>
  root.kind === "change" && !inside.includes("/") && extname(inside).toLowerCase() === ".json";

/**
 * Save a text file of a root, against the revision it was read at. Only a text file that is there
 * — and one the editor could have opened — is written: the browser edits files, it does not make
 * them or write over a binary. A file that changed since it was read is refused with a conflict
 * rather than overwritten: an agent may be writing the same file. The revision is the one the
 * plan's own route uses, so `PLAN.md` saved here and there agree.
 *
 * Written atomically (a reader sees the old text or the new, never half) to where the path really
 * is, so a symlink keeps pointing where it did, and with the file's own mode, so an executable
 * script stays executable. The save is announced, as the plan's is, so open pages read it again.
 */
export const saveFile = (
  change: Change,
  root: Root,
  body: { readonly file: string; readonly text: string; readonly baseRevision?: string | undefined },
): Effect.Effect<{ readonly revision: string }, FileError | ConflictError, Changes | Bus> =>
  Effect.gen(function* () {
    if (isFinished(change)) return yield* badRequest("this change is finished: its files are read-only");
    const resolved = yield* resolveRoot(change, root);
    const relative = yield* relativeInside(body.file);
    const { target, inside } = yield* resolveInside(resolved, relative);
    if (storeOwned(root, inside)) {
      return yield* badRequest(`${relative} is the change's own record: it is read-only here`);
    }
    const info = yield* io(relative, () => stat(target));
    if (!info.isFile()) return yield* badRequest(`${relative} is not a file`);
    if (info.size > TEXT_LIMIT || IMAGE_TYPES[extname(target).toLowerCase()]) {
      return yield* badRequest(`${relative} is not a text file the editor opens`);
    }
    const current = decodeText(yield* io(relative, () => readFile(target)));
    if (current === undefined) return yield* badRequest(`${relative} is not a text file the editor opens`);
    if (body.baseRevision !== undefined && textRevision(current) !== body.baseRevision) {
      return yield* new ConflictError({ message: `${relative} changed on disk: reload it before saving` });
    }
    yield* io(relative, () => writeAtomic(target, body.text, { mode: info.mode & 0o7777 }));
    yield* (yield* Bus).announce("changes");
    return { revision: textRevision(body.text) };
  });
