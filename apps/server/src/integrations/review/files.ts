/**
 * The review tab's file browser: a tree, one file as the page shows it, saving a text file back, and
 * making, renaming and deleting files and folders — over one of two roots: a change's checkout of a repository, or the change's own folder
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
 * made on where a path really is, symlinks resolved. The checks are made just before the work,
 * not under a lock: someone else on the machine who swaps a folder for a link in between can still
 * win that race — the page itself cannot make links. The store's own records at the top of the
 * change folder (`change.json` and the other `*.json` there) are read-only here: the store writes
 * them under its own lock and revision.
 */
import type { Stats } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  relative as relativeTo,
  sep,
} from "node:path";
import { Effect } from "effect";
import { BadRequestError, ConflictError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import type {
  DeletionAssessment,
  FileContent,
  FileList,
  FilePlaced,
  LostPath,
  TreeEntry,
  TreeListing,
} from "@corvi/contracts/integrations/review";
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
    return { entries: (yield* folderLevel(root, target, relative)).map(({ entry }) => entry) };
  });

/** The entries of one folder of a resolved root, each with where it really is: what the change
 * folder's tree shows of it, and where a walk goes on from. */
const folderLevel = (
  root: ResolvedRoot,
  target: string,
  relative: string,
): Effect.Effect<readonly { readonly entry: TreeEntry; readonly where: string }[], FileError> =>
  Effect.gen(function* () {
    const names = yield* io(relative || "the change folder", () => readdir(target));
    const prefix = relative === "" ? "" : `${relative}/`;
    const directories: { entry: TreeEntry; where: string }[] = [];
    const files: { entry: TreeEntry; where: string }[] = [];
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      const path = `${prefix}${name}`;
      const where = yield* Effect.promise(() => realpath(join(target, name)).catch(() => undefined));
      if (where === undefined || typeof placeIn(root, where) !== "string") continue;
      const info = yield* Effect.promise(() => stat(where).catch(() => undefined));
      if (info?.isDirectory()) directories.push({ entry: { name, path, kind: "directory" }, where });
      else if (info?.isFile()) files.push({ entry: { name, path, kind: "file" }, where });
    }
    return [...directories, ...files];
  });

/** The most paths quick open is sent for one root: past it a root is a dataset rather than a
 * project, and the page could not filter it as you type. */
export const QUICK_OPEN_LIMIT = 50_000;

/** Every browsable file of a root, for quick open: what the tree shows, every folder opened. */
export const filesOf = (
  change: Change,
  root: Root,
  limit: number = QUICK_OPEN_LIMIT,
): Effect.Effect<FileList, FileError, Changes> =>
  Effect.gen(function* () {
    const all =
      root.kind === "repository"
        ? yield* checkoutFilesOf(change, root.repo)
        : yield* changeFolderFilesOf(change, limit);
    const files = [...all].sort((a, b) => a.localeCompare(b));
    return files.length > limit
      ? { files: files.slice(0, limit), truncated: true }
      : { files, truncated: false };
  });

/** Every file of the change's checkout of `repo`, as git lists it. */
const checkoutFilesOf = (
  change: Change,
  repo: string,
): Effect.Effect<readonly string[], BadRequestError, Changes> =>
  Effect.gen(function* () {
    const worktree = yield* checkoutOf(change, repo);
    return yield* (yield* Repositories)
      .listFiles({ directory: AbsolutePath.make(worktree), under: "" })
      .pipe(
        Effect.mapError((error) =>
          badRequest(
            error._tag === "NotARepository" ? `${error.directory} is not a repository` : error.message,
          ),
        ),
      );
  }).pipe(Effect.provide(repositoriesOverShell));

/** Every file of the change folder, by the tree's rules, folder by folder. A folder reached twice
 * through links is walked once, and the walk stops a little past the limit — far enough for
 * `filesOf` to say the list was cut. */
const changeFolderFilesOf = (
  change: Change,
  limit: number,
): Effect.Effect<readonly string[], FileError, Changes> =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(change, { kind: "change" });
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

/** Where a path that is not there yet would be, really: its nearest existing folder resolved,
 * symlinks and all, with the rest appended — refused like `resolveInside` refuses an existing path
 * when that is anywhere the root may not show, and a conflict when something is there already. */
const resolveNew = (
  root: ResolvedRoot,
  relative: string,
): Effect.Effect<{ readonly target: string; readonly inside: string }, FileError | ConflictError> =>
  Effect.gen(function* () {
    if (relative === "") return yield* badRequest("a file needs a name");
    const there = yield* Effect.promise(() =>
      lstat(join(root.directory, relative)).then(
        () => true,
        () => false,
      ),
    );
    if (there) return yield* new ConflictError({ message: `${relative} is there already` });
    const parts = relative.split("/");
    let existing = parts.length - 1;
    let folder: string | undefined;
    while (folder === undefined) {
      const candidate = join(root.directory, ...parts.slice(0, existing));
      folder = yield* Effect.promise(() => realpath(candidate).catch(() => undefined));
      if (folder === undefined) existing -= 1;
      if (existing < 0) return yield* badRequest(`${relative}: its folder is not there`);
    }
    const isFolder = yield* Effect.promise(() =>
      stat(folder).then(
        (info) => info.isDirectory(),
        () => false,
      ),
    );
    if (!isFolder)
      return yield* badRequest(`${relative}: ${parts.slice(0, existing).join("/")} is not a folder`);
    const target = join(folder, ...parts.slice(existing));
    const inside = placeIn(root, target);
    if (typeof inside !== "string") return yield* badRequest(`${relative}: ${inside.message}`);
    return { target, inside };
  });

/** A file-system call that makes something where nothing may be: what was there already is a
 * conflict, never written over; any other failure is said as `io` says it. */
const exclusive = <A>(what: string, work: () => Promise<A>): Effect.Effect<A, FileError | ConflictError> =>
  Effect.tryPromise({ try: work, catch: (cause) => cause }).pipe(
    Effect.catch((cause): Effect.Effect<A, FileError | ConflictError> =>
      (cause as NodeJS.ErrnoException | undefined)?.code === "EEXIST"
        ? Effect.fail(new ConflictError({ message: `${what} is there already` }))
        : io<A>(what, () => Promise.reject(cause as Error)),
    ),
  );

/** Give an existing file a second name, failing with `EEXIST` when the name is taken: `link` of
 * `node:fs/promises`. The caller supplies it, since whether it works is up to the file system. */
export type HardLink = (existing: string, created: string) => Promise<void>;

/** Whether an errno says the file system cannot hard-link here, so a rename has to go without
 * the link's no-clobber guarantee. */
const cannotLink = (cause: unknown): boolean =>
  ["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EMLINK"].includes(
    (cause as NodeJS.ErrnoException | undefined)?.code ?? "",
  );

/** Whether git ignores a path of a checkout: something made there is not in the tree, which
 * lists what git shows. The change folder is not a repository: nothing in it is ignored. Only a
 * note for the page, asked after the work is done: a probe that fails says "not ignored" rather
 * than turning a create or rename that happened into a refusal. */
const ignoredIn = (change: Change, root: Root, inside: string): Effect.Effect<boolean, never, Changes> =>
  root.kind === "change"
    ? Effect.succeed(false)
    : Effect.gen(function* () {
        const worktree = yield* checkoutOf(change, root.repo);
        const ignored = yield* (yield* Repositories).ignoredPaths({
          directory: AbsolutePath.make(worktree),
          paths: [inside],
        });
        return ignored.length > 0;
      }).pipe(
        Effect.provide(repositoriesOverShell),
        Effect.catch(() => Effect.succeed(false)),
      );

/** Where something made or moved now is, and — in a checkout — whether git ignores it there. */
const placed = (
  change: Change,
  root: Root,
  file: string,
  inside: string,
): Effect.Effect<FilePlaced, never, Changes> =>
  Effect.map(ignoredIn(change, root, inside), (ignored) => (ignored ? { file, ignored } : { file }));

/** Make the folders a new path is in, where they are missing. */
const makeParents = (relative: string, target: string): Effect.Effect<void, FileError> =>
  io(dirname(relative) === "." ? "the folder" : dirname(relative), () =>
    mkdir(dirname(target), { recursive: true }),
  ).pipe(Effect.asVoid);

/**
 * Make a new, empty file — or, with `kind: "folder"`, an empty folder — in a root: the browser's
 * New file and New folder. The folders on the way are made when they are missing; the path is
 * confined exactly as a save's is: not out of the root, not in `.git`, not in a checkout from the
 * change folder, and not among the change's own records or shelves. Something already at the path is a
 * conflict, never written over: a file is opened with `wx`, a folder made without `recursive`.
 * Announced like a save, so open pages read the trees again. In a checkout the answer says when git
 * ignores the new path, since the tree will not list it.
 */
export const createPath = (
  change: Change,
  root: Root,
  body: { readonly file: string; readonly kind?: "file" | "folder" | undefined },
): Effect.Effect<FilePlaced, FileError | ConflictError, Changes | Bus> =>
  Effect.gen(function* () {
    if (isFinished(change)) return yield* badRequest("this change is finished: its files are read-only");
    const resolved = yield* resolveRoot(change, root);
    const relative = yield* relativeInside(body.file);
    const { target, inside } = yield* resolveNew(resolved, relative);
    if (storeOwned(root, inside))
      return yield* badRequest(`${relative} is a name the change's own records take`);
    if (isShelf(root, inside)) return yield* badRequest(`${relative} is where the change keeps its shelves`);
    yield* makeParents(relative, target);
    if (body.kind === "folder") yield* exclusive(relative, () => mkdir(target));
    else yield* exclusive(relative, () => open(target, "wx").then((handle) => handle.close()));
    yield* (yield* Bus).announce("changes");
    return yield* placed(change, root, relative, inside);
  });

/** Whether a path is the change's shelves, or one of them: the Shelves list applies and deletes those,
 * and finds them where they are. */
const isShelf = (root: Root, inside: string): boolean =>
  root.kind === "change" && inside.split("/")[0]?.toLowerCase() === "shelves";

/** The first of `links` (paths on disk) that leads to one of the change's repositories or its
 * checkout of one: such a link in the change folder is how the change finds it. */
const linkToCheckout = (
  change: Change,
  links: readonly string[],
): Effect.Effect<string | undefined, never, Changes> =>
  Effect.gen(function* () {
    if (links.length === 0) return undefined;
    const changes = yield* Changes;
    const places = new Set<string>();
    for (const spec of change.checkouts ?? []) {
      places.add(yield* real(spec.path));
      const worktree = yield* changes.checkout(change, spec.path);
      if (worktree) places.add(yield* real(worktree));
    }
    for (const link of links) if (places.has(yield* real(link))) return link;
    return undefined;
  });

/** An entry of a root that is to be moved or deleted as it is: its folder resolved, its own name not
 * followed, so a link is the link. Refused where the root may not show it; for the change's own
 * records — a link to one is as read-only as the record, as a save treats it — and its shelves; and, in
 * the change folder, for a link to one of the change's repositories or checkouts. */
const resolveEntry = (
  change: Change,
  root: Root,
  resolved: ResolvedRoot,
  relative: string,
): Effect.Effect<
  { readonly target: string; readonly inside: string; readonly info: Stats },
  FileError,
  Changes
> =>
  Effect.gen(function* () {
    const folder = yield* resolveInside(
      resolved,
      relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : "",
    );
    const target = join(folder.target, basename(relative));
    const inside = placeIn(resolved, target);
    if (typeof inside !== "string") return yield* badRequest(`${relative}: ${inside.message}`);
    const info = yield* io(relative, () => lstat(target));
    const record = badRequest(`${relative} is the change's own record: it is read-only here`);
    if (storeOwned(root, inside)) return yield* record;
    if (isShelf(root, inside)) {
      return yield* badRequest(`${relative}: the change's shelves are managed from the Shelves list`);
    }
    if (info.isSymbolicLink()) {
      const pointsAt = yield* Effect.promise(() => realpath(target).catch(() => undefined));
      const at = pointsAt === undefined ? undefined : placeIn(resolved, pointsAt);
      if (typeof at === "string" && storeOwned(root, at)) return yield* record;
      if (root.kind === "change" && (yield* linkToCheckout(change, [target])) !== undefined) {
        return yield* badRequest(`${relative} links to a repository of this change: it stays where it is`);
      }
    }
    return { target, inside, info };
  });

/** The checkout a folder of the change folder holds, if it holds one. */
const checkoutIn = (resolved: ResolvedRoot, inside: string): string | undefined =>
  [...resolved.fenced].find((checkout) => checkout.startsWith(`${inside}/`));

/**
 * Rename (or move) one file or folder within its root: the browser's Rename. The entry is renamed
 * as it is — a symlink stays a link, pointing where it did. The change's own records, its shelves and
 * the links to its repositories are not renamed, nor is a folder that holds a checkout the change folder fences off, nor a folder moved
 * into itself. The new path is confined as a new file's is, and nothing already there is ever
 * written over: a file is hard-linked to its new name, which fails when the name is taken, and then
 * unlinked from the old one; a folder (and a file where the file system cannot hard-link) is
 * renamed after the new name is seen to be free — a narrow race, taken knowingly.
 *
 * In a checkout this is the file system's rename unless `git` is asked for: then it is `git mv`,
 * the rename staged, which git refuses for a path it does not track.
 */
export const renamePath = (
  change: Change,
  root: Root,
  body: { readonly from: string; readonly to: string; readonly git?: boolean | undefined },
  hardLink: HardLink,
): Effect.Effect<FilePlaced, FileError | ConflictError, Changes | Bus> =>
  Effect.gen(function* () {
    if (isFinished(change)) return yield* badRequest("this change is finished: its files are read-only");
    if (body.git && root.kind !== "repository") return yield* badRequest("git mv is for a checkout's files");
    const resolved = yield* resolveRoot(change, root);
    const from = yield* relativeInside(body.from);
    const to = yield* relativeInside(body.to);
    if (from === "") return yield* badRequest("the folder itself is not renamed");
    const { target: source, inside: sourceInside, info } = yield* resolveEntry(change, root, resolved, from);
    const isFolder = info.isDirectory();
    const checkout = isFolder ? checkoutIn(resolved, sourceInside) : undefined;
    if (checkout !== undefined) {
      return yield* badRequest(`${from} holds the checkout ${checkout}: it is not moved from here`);
    }
    if (from === to) return yield* placed(change, root, to, sourceInside);
    if (isFolder && to.startsWith(`${from}/`)) return yield* badRequest(`${from} cannot move into itself`);
    const { target, inside } = yield* resolveNew(resolved, to);
    if (storeOwned(root, inside)) return yield* badRequest(`${to} is a name the change's own records take`);
    if (isShelf(root, inside)) return yield* badRequest(`${to} is where the change keeps its shelves`);
    if (isFolder && inside.startsWith(`${sourceInside}/`)) {
      return yield* badRequest(`${from} cannot move into itself`);
    }
    yield* makeParents(to, target);
    if (body.git && root.kind === "repository") {
      const worktree = yield* checkoutOf(change, root.repo);
      yield* Effect.gen(function* () {
        yield* (yield* Repositories).movePath({
          directory: AbsolutePath.make(worktree),
          from: sourceInside,
          to: inside,
        });
      }).pipe(
        Effect.mapError((error) => badRequest(error.message)),
        Effect.provide(repositoriesOverShell),
      );
    } else {
      const linked = isFolder
        ? false
        : yield* exclusive(to, () =>
            hardLink(source, target).then(
              () => true,
              (cause: unknown) => {
                if (cannotLink(cause)) return false;
                throw cause;
              },
            ),
          );
      if (linked) yield* io(from, () => unlink(source));
      else {
        const taken = yield* Effect.promise(() =>
          lstat(target).then(
            () => true,
            () => false,
          ),
        );
        if (taken) return yield* new ConflictError({ message: `${to} is there already` });
        yield* io(from, () => rename(source, target));
      }
    }
    yield* (yield* Bus).announce("changes");
    return yield* placed(change, root, to, inside);
  });

/** The most lost paths a deletion's question names; the rest are counted. */
export const LOST_LIMIT = 20;

type FolderSurvey = {
  /** Every file below the folder, relative to it; a link is a file, not followed. */
  readonly files: readonly string[];
  /** Which of `files` are links. */
  readonly links: readonly string[];
  /** The first folder found to hold a `.git`: a repository of its own. The walk stops there. */
  readonly repository: string | undefined;
};

const surveyFolder = async (folder: string): Promise<FolderSurvey> => {
  const files: string[] = [];
  const links: string[] = [];
  const pending = [""];
  for (let prefix = pending.pop(); prefix !== undefined; prefix = pending.pop()) {
    for (const entry of await readdir(join(folder, prefix), { withFileTypes: true })) {
      if (entry.name === ".git") return { files, links, repository: prefix.replace(/\/$/, "") };
      if (entry.isDirectory()) pending.push(`${prefix}${entry.name}/`);
      else files.push(`${prefix}${entry.name}`);
      if (entry.isSymbolicLink()) links.push(`${prefix}${entry.name}`);
    }
  }
  return { files, links, repository: undefined };
};

/** An entry that may be deleted, what deleting it would lose, and where it is. */
const assessEntry = (
  change: Change,
  root: Root,
  file: string,
): Effect.Effect<
  { readonly target: string; readonly isFolder: boolean; readonly assessment: DeletionAssessment },
  FileError,
  Changes
> =>
  Effect.gen(function* () {
    if (isFinished(change)) return yield* badRequest("this change is finished: its files are read-only");
    const resolved = yield* resolveRoot(change, root);
    const relative = yield* relativeInside(file);
    if (relative === "") return yield* badRequest("the folder itself is not deleted");
    const { target, inside, info } = yield* resolveEntry(change, root, resolved, relative);
    const isFolder = info.isDirectory();
    const checkout = isFolder ? checkoutIn(resolved, inside) : undefined;
    if (checkout !== undefined) {
      return yield* badRequest(`${relative} holds the checkout ${checkout}: it is not deleted from here`);
    }
    const survey = isFolder
      ? yield* io(relative, () => surveyFolder(target))
      : { files: [], links: [], repository: undefined };
    if (survey.repository !== undefined) {
      const repository = survey.repository === "" ? relative : `${relative}/${survey.repository}`;
      return yield* badRequest(`${repository} is a repository of its own: it is not deleted from here`);
    }
    if (root.kind === "change") {
      const link = yield* linkToCheckout(
        change,
        survey.links.map((path) => join(target, path)),
      );
      if (link !== undefined) {
        const name = `${relative}/${relativeTo(target, link)}`;
        return yield* badRequest(`${name} links to a repository of this change: it stays where it is`);
      }
    }
    const unrecoverable: readonly LostPath[] =
      root.kind === "repository"
        ? yield* lostInCheckout(change, root.repo, inside)
        : (isFolder ? survey.files.map((path) => `${inside}/${path}`) : [inside]).map((path) => ({
            path,
            reason: "not-in-git",
          }));
    // What the answer is about: each lost file as it is now. An ignored folder counts by its name
    // alone, so a build writing into it does not make every answer a stale one.
    const facts: (readonly [string, string, number, number])[] = [];
    const lost: LostPath[] = [];
    for (const { path, reason } of unrecoverable) {
      const now = yield* Effect.promise(() => lstat(join(resolved.directory, path)).catch(() => undefined));
      if (now === undefined) continue;
      const folder = now.isDirectory();
      lost.push({ path: folder ? `${path}/` : path, reason });
      facts.push([path, reason, folder ? 0 : now.size, folder ? 0 : now.mtimeMs]);
    }
    return {
      target,
      isFolder,
      assessment: {
        file: relative,
        kind: isFolder ? "folder" : "file",
        files: isFolder ? survey.files.length : 1,
        lost: lost.slice(0, LOST_LIMIT),
        lostCount: lost.length,
        revision: textRevision(JSON.stringify([isFolder, inside, facts])),
      },
    };
  });

/** What git cannot bring back of a path of the change's checkout of `repo`. */
const lostInCheckout = (
  change: Change,
  repo: string,
  inside: string,
): Effect.Effect<readonly LostPath[], BadRequestError, Changes> =>
  Effect.gen(function* () {
    const worktree = yield* checkoutOf(change, repo);
    return yield* (yield* Repositories)
      .unrecoverablePaths({ directory: AbsolutePath.make(worktree), under: inside })
      .pipe(
        Effect.mapError((error) =>
          badRequest(
            error._tag === "NotARepository" ? `${error.directory} is not a repository` : error.message,
          ),
        ),
      );
  }).pipe(Effect.provide(repositoriesOverShell));

/** What deleting a file or folder would lose, for the page to ask about first: the same checks and
 * the same refusals as the delete itself. */
export const assessDeletion = (
  change: Change,
  root: Root,
  file: string,
): Effect.Effect<DeletionAssessment, FileError, Changes> =>
  Effect.map(assessEntry(change, root, file), ({ assessment }) => assessment);

/**
 * Delete one file or folder of a root for good: the browser's Delete. There is no trash, so it takes
 * the revision of the assessment the user said yes to, and assesses again: when what would be lost is
 * not what was shown, it is a conflict and nothing is deleted. A write that lands after that second
 * look is lost with the rest.
 *
 * The entry goes as it is: a link is removed, never what it points at. Not deleted from here: the
 * root, the change's own records and shelves, a link in the change folder to one of its repositories
 * or checkouts (or a folder with one in it), and a folder that holds a checkout or any other
 * repository, whose commits the assessment does not see. Git is not told: a tracked file shows as
 * deleted, to commit. Announced like a save, also when only part of a folder could be removed.
 */
export const deletePath = (
  change: Change,
  root: Root,
  input: { readonly file: string; readonly revision: string },
): Effect.Effect<void, FileError | ConflictError, Changes | Bus> =>
  Effect.gen(function* () {
    const { target, isFolder, assessment } = yield* assessEntry(change, root, input.file);
    if (assessment.revision !== input.revision) {
      return yield* new ConflictError({
        message: `${assessment.file} changed since you were asked: nothing was deleted`,
      });
    }
    const bus = yield* Bus;
    yield* io(assessment.file, () => (isFolder ? rm(target, { recursive: true }) : unlink(target))).pipe(
      Effect.ensuring(bus.announce("changes")),
    );
  });
