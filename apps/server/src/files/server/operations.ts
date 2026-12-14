/**
 * The file API's operations over one resolved root: list a directory, list every file (quick
 * open), read, save against a revision, create, move, copy, and assess-then-delete. Confinement is
 * `confine.ts`'s; what each root is and allows is `roots.ts`'s.
 *
 * Every change is announced on the bus (`changes`), so open pages read their trees again.
 */
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
} from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, extname, join, relative as relativeTo } from "node:path";
import { Effect } from "effect";
import { ConflictError, type BadRequestError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import type {
  DeletionAssessment,
  FileContent,
  FileList,
  FilePlaced,
  FileRootRef,
  LostPath,
  TreeEntry,
  TreeListing,
} from "@corvi/contracts/files";
import { Repositories } from "@corvi/repositories";
import { Bus, Changes } from "../../integrations/api/capabilities.ts";
import { repositoriesOverShell } from "../../change/lifecycle-layer.ts";
import { textRevision, writeAtomic } from "../../capabilities/files.ts";
import {
  badRequest,
  checkoutIn,
  exclusive,
  io,
  linkToCheckout,
  placeIn,
  isShelf,
  linkRefusal,
  relativeInside,
  resolveEntry,
  resolveInside,
  resolveNew,
  storeOwned,
  type FileError,
} from "./confine.ts";
import {
  builtinFolders,
  builtinPart,
  checkoutOf,
  resolveRoot,
  workspaceDirectory,
  type ResolvedRoot,
} from "./roots.ts";

/** The largest text file a viewer is given: past it, a file is a log or generated output. */
export const TEXT_LIMIT = 1024 * 1024;

/** The largest image the page is sent, base64 in JSON. */
export const IMAGE_LIMIT = 10 * 1024 * 1024;

/** The most paths quick open is sent for one root. */
export const QUICK_OPEN_LIMIT = 50_000;

/** The most lost paths a deletion's question names; the rest are counted. */
export const LOST_LIMIT = 20;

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

type Needs = Changes;

/** Give an existing file a second name, failing with `EEXIST` when the name is taken: `link` of
 * `node:fs/promises`. The caller supplies it, since whether it works is up to the file system. */
export type HardLink = (existing: string, created: string) => Promise<void>;

const prefixed = (prefix: string, path: string): string => (path === "" ? prefix : `${prefix}/${path}`);

/** A root a request may change: refused, before anything is looked at, when it is read-only. */
const writable = (ref: FileRootRef): Effect.Effect<ResolvedRoot, FileError, Needs> =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(ref);
    if (root.readOnly) return yield* badRequest(root.readOnly);
    return root;
  });

const gitError = (error: {
  readonly _tag: string;
  readonly message: string;
  readonly directory?: unknown;
}): BadRequestError =>
  badRequest(
    error._tag === "NotARepository" ? `${String(error.directory)} is not a repository` : error.message,
  );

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
    if (relative === "") {
      return {
        entries: builtinFolders().map(({ name }) => ({ name, path: name, kind: "directory" as const })),
      };
    }
    const part = yield* builtinPart(root, relative);
    const entries = yield* listIn(part.root, part.relative);
    return { entries: entries.map((entry) => ({ ...entry, path: prefixed(part.prefix, entry.path) })) };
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
    if (ref._tag === "builtin") {
      for (const { name } of builtinFolders()) {
        const part = yield* builtinPart(root, name);
        all.push(...(yield* diskFiles(part.root, limit)).map((path) => prefixed(name, path)));
      }
    } else if (root.listing === "git") all.push(...(yield* gitFiles(root, "")));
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

/** One file of a root, as a viewer shows it: text with its revision, an image, or a description
 * of what it is when it is neither or too large. */
export const readFileOf = (ref: FileRootRef, file: string): Effect.Effect<FileContent, FileError, Needs> =>
  Effect.gen(function* () {
    const { root, relative } = yield* locate(ref, file);
    const { target } = yield* resolveInside(root, relative);
    const info = yield* io(file, () => stat(target));
    if (!info.isFile()) return yield* badRequest(`${file} is not a file`);
    const bytes = info.size;
    const mime = IMAGE_TYPES[extname(target).toLowerCase()];
    if (mime) {
      if (bytes > IMAGE_LIMIT) return { _tag: "TooLarge", bytes, limit: IMAGE_LIMIT } as const;
      const data = yield* io(file, () => readFile(target));
      return { _tag: "Image", mime, base64: data.toString("base64"), bytes } as const;
    }
    if (bytes > TEXT_LIMIT) return { _tag: "TooLarge", bytes, limit: TEXT_LIMIT } as const;
    const text = decodeText(yield* io(file, () => readFile(target)));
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
    const root = yield* writable(ref);
    const relative = yield* relativeInside(body.file);
    const { target, inside } = yield* resolveInside(root, relative);
    if (storeOwned(root, inside)) {
      return yield* badRequest(`${relative} is the change's own record: it is read-only here`);
    }
    if (isShelf(root, inside)) {
      return yield* badRequest(`${relative}: the change's shelves are managed from the Shelves list`);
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

/** Whether git ignores a path of a checkout: something made there is not in the tree, which lists
 * what git shows. Only a note for the page, asked after the work is done: a probe that fails says
 * "not ignored" rather than turning work that happened into a refusal. */
const ignoredIn = (root: ResolvedRoot, inside: string): Effect.Effect<boolean, never, Needs> =>
  root.ref._tag !== "checkout" || root.change === undefined
    ? Effect.succeed(false)
    : Effect.gen(function* () {
        const worktree = yield* checkoutOf(root.change!, (root.ref as { repo: string }).repo);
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
const placed = (root: ResolvedRoot, file: string, inside: string): Effect.Effect<FilePlaced, never, Needs> =>
  Effect.map(ignoredIn(root, inside), (ignored) => (ignored ? { file, ignored } : { file }));

/** Make the folders a new path is in, where they are missing. */
/** Make the folders on the way to `target`, answering the first one it made (none when they were
 * all there): what a refused copy or move takes back with it. */
const makeParents = (relative: string, target: string): Effect.Effect<string | undefined, FileError> =>
  io(dirname(relative) === "." ? "the folder" : dirname(relative), () =>
    mkdir(dirname(target), { recursive: true }),
  );

/** Take back the folders a refused copy or move made on its way. */
const unmakeParents = (made: string | undefined): Effect.Effect<void> =>
  made === undefined
    ? Effect.void
    : Effect.promise(() => rm(made, { recursive: true, force: true }).catch(() => undefined));

/**
 * Make a new file (empty, or with `content`) or an empty folder. The folders on the way are made
 * when they are missing; something already at the path is a conflict, never written over: a file
 * is opened with `wx`, a folder made without `recursive`.
 */
export const createPath = (
  ref: FileRootRef,
  body: {
    readonly file: string;
    readonly kind?: "file" | "folder" | undefined;
    readonly content?: string | undefined;
  },
): Effect.Effect<FilePlaced, FileError | ConflictError, Needs | Bus> =>
  Effect.gen(function* () {
    const relative = yield* relativeInside(body.file);
    // A workspace's folder is made by its first file, once the root and the path are both known
    // to be ones a create may make; a refused request leaves no folder behind.
    if (ref._tag === "workspace") {
      yield* writable(ref);
      if (relative === "") return yield* badRequest("a file needs a name");
      yield* io("the workspace's folder", () =>
        mkdir(workspaceDirectory(ref.workspace), { recursive: true }),
      );
    }
    const root = yield* writable(ref);
    const { target, inside } = yield* resolveNew(root, relative);
    yield* makeParents(relative, target);
    if (body.kind === "folder") yield* exclusive(relative, () => mkdir(target));
    else {
      yield* exclusive(relative, () =>
        open(target, "wx").then(async (handle) => {
          try {
            if (body.content) await handle.writeFile(body.content, "utf8");
          } finally {
            await handle.close();
          }
        }),
      );
    }
    yield* (yield* Bus).announce("changes");
    return yield* placed(root, relative, inside);
  });

/** Whether an errno says the file system cannot hard-link here, so a rename has to go without the
 * link's no-clobber guarantee. */
const cannotLink = (cause: unknown): boolean =>
  ["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EMLINK"].includes(
    (cause as NodeJS.ErrnoException | undefined)?.code ?? "",
  );

const lexists = (path: string): Effect.Effect<boolean> =>
  Effect.promise(() =>
    lstat(path).then(
      () => true,
      () => false,
    ),
  );

/** The source and target of a move or a copy, checked alike: the source as it is, not the root, not
 * a folder holding a checkout; the target new, not reserved, not inside the source. */
const sourceAndTarget = (
  root: ResolvedRoot,
  body: { readonly from: string; readonly to: string },
  verb: "moved" | "copied",
): Effect.Effect<
  {
    readonly from: string;
    readonly to: string;
    readonly source: Effect.Success<ReturnType<typeof resolveEntry>>;
    readonly isFolder: boolean;
  },
  FileError,
  Needs
> =>
  Effect.gen(function* () {
    const from = yield* relativeInside(body.from);
    const to = yield* relativeInside(body.to);
    if (from === "") return yield* badRequest(`the folder itself is not ${verb}`);
    const source = yield* resolveEntry(root, from);
    const isFolder = source.info.isDirectory();
    const checkout = isFolder ? checkoutIn(root, source.inside) : undefined;
    if (checkout !== undefined)
      return yield* badRequest(`${from} holds the checkout ${checkout}: it is not ${verb} from here`);
    if (isFolder && to.startsWith(`${from}/`)) return yield* badRequest(`${from} cannot go into itself`);
    return { from, to, source, isFolder };
  });

/**
 * Rename (or move) one file or folder within its root. The entry is renamed as it is — a symlink
 * stays a link, pointing where it did. Nothing already at the new path is ever written over: a
 * file is hard-linked to its new name, which fails when the name is taken, and then unlinked from
 * the old one; a folder (and a file where the file system cannot hard-link) is renamed after the
 * new name is seen to be free — a narrow race, taken knowingly.
 *
 * In a checkout this is the file system's rename unless `git` is asked for: then it is `git mv`,
 * the rename staged, which git refuses for a path it does not track.
 */
export const movePath = (
  ref: FileRootRef,
  body: { readonly from: string; readonly to: string; readonly git?: boolean | undefined },
  hardLink: HardLink,
): Effect.Effect<FilePlaced, FileError | ConflictError, Needs | Bus> =>
  Effect.gen(function* () {
    const root = yield* writable(ref);
    if (body.git && ref._tag !== "checkout") return yield* badRequest("git mv is for a checkout's files");
    const { from, to, source, isFolder } = yield* sourceAndTarget(root, body, "moved");
    if (from === to) return yield* placed(root, to, source.inside);
    const { target, inside } = yield* resolveNew(root, to);
    if (isFolder && inside.startsWith(`${source.inside}/`))
      return yield* badRequest(`${from} cannot go into itself`);
    // What the move carries: a folder holding a repository of its own, or a link to one of the
    // change's repositories, stays; the links that are fine where they are must still be fine
    // where they land, checked once they are there.
    const carried = yield* carriedLinks(root, source.target, from, isFolder, source.info.isSymbolicLink());
    const madeParents = yield* makeParents(to, target);
    const gitMove = (fromInside: string, toInside: string): Effect.Effect<void, FileError, Needs> =>
      Effect.gen(function* () {
        if (ref._tag !== "checkout" || root.change === undefined) return;
        const worktree = yield* checkoutOf(root.change, ref.repo);
        yield* Effect.gen(function* () {
          yield* (yield* Repositories).movePath({
            directory: AbsolutePath.make(worktree),
            from: fromInside,
            to: toInside,
          });
        }).pipe(
          Effect.mapError((error) => badRequest(error.message)),
          Effect.provide(repositoriesOverShell),
        );
      });
    const undo = body.git ? gitMove(inside, source.inside) : io(from, () => rename(target, source.target));
    if (body.git && ref._tag === "checkout" && root.change !== undefined) {
      yield* gitMove(source.inside, inside);
    } else {
      const linked = isFolder
        ? false
        : yield* exclusive(to, () =>
            hardLink(source.target, target).then(
              () => true,
              (cause: unknown) => {
                if (cannotLink(cause)) return false;
                throw cause;
              },
            ),
          );
      if (linked) yield* io(from, () => unlink(source.target));
      else {
        if (yield* lexists(target)) return yield* new ConflictError({ message: `${to} is there already` });
        yield* io(from, () => rename(source.target, target));
      }
    }
    const refused = yield* misplacedLink(root, target, carried);
    if (refused !== undefined) {
      yield* undo;
      yield* unmakeParents(madeParents);
      const shown = refused.path === "" ? from : `${from}/${refused.path}`;
      return yield* badRequest(
        `${shown} would ${refused.reason.replace(/^links/, "link")} from ${to}: it is not moved`,
      );
    }
    yield* (yield* Bus).announce("changes");
    return yield* placed(root, to, inside);
  });

/** The links a move carries, relative to what is moved ("" for a moved link itself), refused up
 * front when the folder holds a repository of its own or a link to one of the change's
 * repositories. A link already refused where it is (one that leads nowhere, say) is not the move's
 * business: only those that are fine now are checked where they land. */
const carriedLinks = (
  root: ResolvedRoot,
  source: string,
  from: string,
  isFolder: boolean,
  isLink: boolean,
): Effect.Effect<readonly string[], FileError, Needs> =>
  Effect.gen(function* () {
    const links = isFolder
      ? yield* Effect.gen(function* () {
          const survey = yield* io(from, () => surveyFolder(source));
          if (survey.repository !== undefined) {
            const shown = survey.repository === "" ? from : `${from}/${survey.repository}`;
            return yield* badRequest(`${shown} is a repository of its own: it is not moved`);
          }
          return survey.links;
        })
      : isLink
        ? [""]
        : [];
    const fine: string[] = [];
    for (const link of links) {
      const at = link === "" ? source : join(source, link);
      if ((yield* linkToCheckout(root, [at])) !== undefined) {
        const shown = link === "" ? from : `${from}/${link}`;
        return yield* badRequest(`${shown} links to a repository of this change: it stays where it is`);
      }
      if ((yield* linkRefusal(root, at)) === undefined) fine.push(link);
    }
    return fine;
  });

/** The first of `links` (relative to `placed`, "" for `placed` itself) that may not be where it
 * now is, and why. */
const misplacedLink = (
  root: ResolvedRoot,
  placed: string,
  links: readonly string[],
): Effect.Effect<{ readonly path: string; readonly reason: string } | undefined, never, Needs> =>
  Effect.gen(function* () {
    for (const link of links) {
      const reason = yield* linkRefusal(root, link === "" ? placed : join(placed, link));
      if (reason !== undefined) return { path: link, reason };
    }
    return undefined;
  });

type CopyPlan = {
  readonly folders: string[];
  readonly files: string[];
  readonly links: { path: string; to: string }[];
};

/** What copying `source` takes, relative to it, refused before anything is written when it would
 * carry something out of the root: a link that resolves outside it (or nowhere), a `.git`, a
 * fenced checkout, or a link to one of the change's repositories. */
const planCopy = (
  root: ResolvedRoot,
  source: string,
  from: string,
): Effect.Effect<CopyPlan, FileError, Needs> =>
  Effect.gen(function* () {
    const plan: CopyPlan = { folders: [], files: [], links: [] };
    const visit = (path: string): Effect.Effect<void, FileError, Needs> =>
      Effect.gen(function* () {
        const at = path === "" ? source : join(source, path);
        const shown = path === "" ? from : `${from}/${path}`;
        const info = yield* io(shown, () => lstat(at));
        if (info.isSymbolicLink()) {
          const refused = yield* linkRefusal(root, at);
          if (refused !== undefined) return yield* badRequest(`${shown} ${refused}: it is not copied`);
          plan.links.push({ path, to: yield* io(shown, () => readlink(at)) });
        } else if (info.isDirectory()) {
          const inside = placeIn(root, at);
          if (typeof inside !== "string") return yield* badRequest(`${shown}: ${inside.message}`);
          plan.folders.push(path);
          for (const name of yield* io(shown, () => readdir(at))) {
            if (name === ".git")
              return yield* badRequest(`${shown} is a repository of its own: it is not copied`);
            yield* visit(path === "" ? name : `${path}/${name}`);
          }
        } else if (info.isFile()) plan.files.push(path);
      });
    yield* visit("");
    return plan;
  });

/**
 * Copy a file, or a folder and everything in it, within its root. Nothing at the target is ever
 * written over (each file is copied with `COPYFILE_EXCL`, each folder made without `recursive`),
 * files keep their mode, and a link inside the root is copied as the link it is. A copy that would
 * carry anything out of the root is refused before anything is written, and one whose links, once
 * placed, lead anywhere a link may not is taken back whole; one that fails halfway otherwise
 * leaves what it copied.
 */
export const copyPath = (
  ref: FileRootRef,
  body: { readonly from: string; readonly to: string },
): Effect.Effect<FilePlaced, FileError | ConflictError, Needs | Bus> =>
  Effect.gen(function* () {
    const root = yield* writable(ref);
    const { from, to, source, isFolder } = yield* sourceAndTarget(root, body, "copied");
    if (from === to) return yield* new ConflictError({ message: `${to} is there already` });
    const { target, inside } = yield* resolveNew(root, to);
    if (isFolder && inside.startsWith(`${source.inside}/`))
      return yield* badRequest(`${from} cannot go into itself`);
    const plan = yield* planCopy(root, source.target, from);
    const madeParents = yield* makeParents(to, target);
    const bus = yield* Bus;
    yield* Effect.gen(function* () {
      for (const folder of plan.folders) {
        yield* exclusive(folder === "" ? to : `${to}/${folder}`, () => mkdir(join(target, folder)));
      }
      for (const file of plan.files) {
        yield* exclusive(file === "" ? to : `${to}/${file}`, () =>
          copyFile(join(source.target, file), join(target, file), constants.COPYFILE_EXCL),
        );
      }
      for (const link of plan.links) {
        yield* exclusive(link.path === "" ? to : `${to}/${link.path}`, () =>
          symlink(link.to, join(target, link.path)),
        );
      }
      // A relative link means something else from its new folder, and links placed beside each
      // other can lead through one another: each is checked where it really is now, and a copy
      // with one that may not be there is taken back whole. The target was not there before.
      const refused = yield* misplacedLink(
        root,
        target,
        plan.links.map((link) => link.path),
      );
      if (refused !== undefined) {
        yield* io(to, () => rm(target, { recursive: true, force: true }));
        yield* unmakeParents(madeParents);
        const shown = refused.path === "" ? from : `${from}/${refused.path}`;
        return yield* badRequest(
          `${shown} would ${refused.reason.replace(/^links/, "link")} from ${to}: it is not copied`,
        );
      }
    }).pipe(Effect.ensuring(bus.announce("changes")));
    return yield* placed(root, to, inside);
  });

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

/** What git cannot bring back of a path of the change's checkout. */
const lostInCheckout = (
  root: ResolvedRoot,
  inside: string,
): Effect.Effect<readonly LostPath[], BadRequestError, Needs> =>
  Effect.gen(function* () {
    if (root.ref._tag !== "checkout" || root.change === undefined) return [];
    const worktree = yield* checkoutOf(root.change, root.ref.repo);
    return yield* (yield* Repositories)
      .unrecoverablePaths({ directory: AbsolutePath.make(worktree), under: inside })
      .pipe(Effect.mapError(gitError));
  }).pipe(Effect.provide(repositoriesOverShell));

/** An entry that may be deleted, what deleting it would lose, and where it is. */
const assessEntry = (
  ref: FileRootRef,
  file: string,
): Effect.Effect<
  { readonly target: string; readonly isFolder: boolean; readonly assessment: DeletionAssessment },
  FileError,
  Needs
> =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(ref);
    if (root.readOnly) return yield* badRequest(root.readOnly);
    const relative = yield* relativeInside(file);
    if (relative === "") return yield* badRequest("the folder itself is not deleted");
    const { target, inside, info } = yield* resolveEntry(root, relative);
    const isFolder = info.isDirectory();
    const checkout = isFolder ? checkoutIn(root, inside) : undefined;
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
    const link = yield* linkToCheckout(
      root,
      survey.links.map((path) => join(target, path)),
    );
    if (link !== undefined) {
      const name = `${relative}/${relativeTo(target, link)}`;
      return yield* badRequest(`${name} links to a repository of this change: it stays where it is`);
    }
    const unrecoverable: readonly LostPath[] =
      root.listing === "git"
        ? yield* lostInCheckout(root, inside)
        : (isFolder ? survey.files.map((path) => `${inside}/${path}`) : [inside]).map((path) => ({
            path,
            reason: "not-in-git",
          }));
    // What the answer is about: each lost file as it is now. An ignored folder counts by its name
    // alone, so a build writing into it does not make every answer a stale one.
    const facts: (readonly [string, string, number, number])[] = [];
    const lost: LostPath[] = [];
    for (const { path, reason } of unrecoverable) {
      const now = yield* Effect.promise(() => lstat(join(root.directory, path)).catch(() => undefined));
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

/** What deleting a file or folder would lose, for the page to ask about first: the same checks and
 * the same refusals as the delete itself. */
export const assessDeletion = (
  ref: FileRootRef,
  file: string,
): Effect.Effect<DeletionAssessment, FileError, Needs> =>
  Effect.map(assessEntry(ref, file), ({ assessment }) => assessment);

/**
 * Delete one file or folder for good. There is no trash, so it takes the revision of the
 * assessment the user said yes to, and assesses again: when what would be lost is not what was
 * shown, it is a conflict and nothing is deleted. A write that lands after that second look is lost
 * with the rest.
 *
 * The entry goes as it is: a link is removed, never what it points at. Git is not told: a tracked
 * file shows as deleted, to commit. Announced also when only part of a folder could be removed.
 */
export const deletePath = (
  ref: FileRootRef,
  input: { readonly file: string; readonly revision: string },
): Effect.Effect<void, FileError | ConflictError, Needs | Bus> =>
  Effect.gen(function* () {
    const { target, isFolder, assessment } = yield* assessEntry(ref, input.file);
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
