/**
 * Confinement: every path arrives from the page relative to its root and is held to it. An
 * absolute path, a `..` that climbs out, `.git`, a fenced checkout and a symlink that resolves
 * outside the root are all refused before anything is read or written, and a listing does not show
 * such a link. Every check is made on where a path really is, symlinks resolved. The checks are made
 * just before the work, not under a lock: someone else on the machine who swaps a folder for a link
 * in between can still win that race — the page itself cannot make links.
 */
import type { Stats } from "node:fs";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, sep } from "node:path";
import { Effect } from "effect";
import {
  BadRequestError,
  ConflictError,
  InternalError,
  NotFoundError,
  type DecodeError,
} from "@corvi/contracts/errors";
import { configPathProblem, holdsCheckoutConfiguration } from "@corvi/contracts/config-files";
import { isChangeRecord, isChangeShelf } from "@corvi/contracts/files";
import { PROJECT_FILE } from "@corvi/contracts/projects";
import { Changes } from "../../integrations/api/capabilities.ts";
import { real, type ResolvedRoot } from "./roots.ts";

export type FileError = BadRequestError | NotFoundError | InternalError | DecodeError;

export const badRequest = (message: string): BadRequestError => new BadRequestError({ message });

/** A file-system call, its failure said in the error taxonomy: a path that is not there is a 404,
 * a file where a folder was meant (or the other way round) or one this server may not touch is the
 * request's mistake, and anything else is ours. */
export const io = <A>(what: string, work: () => Promise<A>): Effect.Effect<A, FileError> =>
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

/** A file-system call that makes something where nothing may be: what was there already is a
 * conflict, never written over; any other failure is said as `io` says it. */
export const exclusive = <A>(
  what: string,
  work: () => Promise<A>,
): Effect.Effect<A, FileError | ConflictError> =>
  Effect.tryPromise({ try: work, catch: (cause) => cause }).pipe(
    Effect.catch((cause): Effect.Effect<A, FileError | ConflictError> =>
      (cause as NodeJS.ErrnoException | undefined)?.code === "EEXIST"
        ? Effect.fail(new ConflictError({ message: `${what} is there already` }))
        : io<A>(what, () => Promise.reject(cause as Error)),
    ),
  );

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

/** Where a real path is inside a root — `/`-separated, "" for the root itself — or why it may not
 * be shown: outside the root, inside `.git`, or inside a checkout the change folder fences off. */
export const placeIn = (root: ResolvedRoot, target: string): string | BadRequestError => {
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

/** Where `relative` really is, symlinks resolved, and where that is inside the root — refused when
 * it is anywhere the root may not show; a path that is not there is a 404. */
export const resolveInside = (
  root: ResolvedRoot,
  relative: string,
): Effect.Effect<{ readonly target: string; readonly inside: string }, FileError> =>
  Effect.gen(function* () {
    const target = yield* io(relative || "the folder", () => realpath(join(root.directory, relative)));
    const inside = placeIn(root, target);
    if (typeof inside !== "string") return yield* badRequest(`${relative}: ${inside.message}`);
    return { target, inside };
  });

/** An entry on disk: where it really is, and what `lstat` says of it. */
type EntryOnDisk = { readonly target: string; readonly info: Stats };

/** Whether `target`, where `found` is, is `source` itself under a name that differs only in case: what a
 * case-insensitive file system answers for a name that is free to take. Two hard links to one file
 * are one inode too, but then the folder lists both names. */
const isSameByCase = async (source: EntryOnDisk, target: string, found: Stats): Promise<boolean> =>
  target !== source.target &&
  dirname(target) === dirname(source.target) &&
  basename(target).toLowerCase() === basename(source.target).toLowerCase() &&
  found.dev === source.info.dev &&
  found.ino === source.info.ino &&
  !(await readdir(dirname(target))).includes(basename(target));

/** Where a path that is not there yet would be, really: its nearest existing folder resolved, with
 * the rest appended — refused like `resolveInside` when that is anywhere the root may not show, or
 * a name the root keeps for itself (`reservedTarget`), and only then a conflict when something is
 * there already. A move names its `source`: that entry under a name differing only in case is no
 * conflict, and is answered as `sameByCase`. */
export const resolveNew = (
  root: ResolvedRoot,
  relative: string,
  source?: EntryOnDisk,
): Effect.Effect<
  { readonly target: string; readonly inside: string; readonly sameByCase: boolean },
  FileError | ConflictError
> =>
  Effect.gen(function* () {
    if (relative === "") return yield* badRequest("a file needs a name");
    const parts = relative.split("/");
    let existing = parts.length - 1;
    let folder: string | undefined;
    while (folder === undefined) {
      const candidate = join(root.directory, ...parts.slice(0, existing));
      folder = yield* Effect.promise(() => realpath(candidate).catch(() => undefined));
      if (folder === undefined) {
        // Not resolved, yet something is there: a link that leads nowhere is no folder to make.
        const dangling = yield* Effect.promise(() =>
          lstat(candidate).then(
            (info) => info.isSymbolicLink(),
            () => false,
          ),
        );
        if (dangling) {
          return yield* badRequest(
            `${relative}: ${parts.slice(0, existing).join("/")} is a link that leads nowhere`,
          );
        }
        existing -= 1;
      }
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
    const reserved = reservedTarget(root, relative, inside);
    if (reserved) return yield* reserved;
    // Looked for last, where the path really is: what is there is nobody's business until the
    // path is known to be one the root may show and take.
    const found = yield* Effect.promise(() => lstat(target).catch(() => undefined));
    if (found === undefined) return { target, inside, sameByCase: false };
    const sameByCase =
      source !== undefined && (yield* io(relative, () => isSameByCase(source, target, found)));
    if (!sameByCase) return yield* new ConflictError({ message: `${relative} is there already` });
    return { target, inside, sameByCase };
  });

/** A file at the top of the change folder that the store owns: its record and its journals. */
export const storeOwned = (root: ResolvedRoot, inside: string): boolean =>
  root.ref._tag === "change" && isChangeRecord(inside);

/** Whether a path is the change's shelves, or one of them: the Shelves list applies and deletes
 * those. */
export const isShelf = (root: ResolvedRoot, inside: string): boolean =>
  root.ref._tag === "change" && isChangeShelf(inside);

/** A refusal for a new path (a create, a move's or a copy's target) the root keeps for itself. */
export const reservedTarget = (
  root: ResolvedRoot,
  relative: string,
  inside: string,
): BadRequestError | undefined => {
  if (storeOwned(root, inside)) return badRequest(`${relative} is a name the change's own records take`);
  if (isShelf(root, inside)) return badRequest(`${relative} is where the change keeps its shelves`);
  const problem = holdsConfiguration(root, inside) ? configPathProblem(inside) : undefined;
  if (problem !== undefined) return badRequest(`${relative}: ${problem}`);
  return undefined;
};

/** Whether a path is where configuration files live — a workspace's folder, a checkout's
 * `.corvi/`, a design principle or decision in its `docs/` — where a reference must be able to
 * name it, so a `:` cannot be in it. */
const holdsConfiguration = (root: ResolvedRoot, inside: string): boolean => {
  switch (root.ref._tag) {
    case "workspace":
      return true;
    case "checkout":
      return holdsCheckoutConfiguration(inside);
    default:
      return false;
  }
};

/** The first of `links` (paths on disk) that leads to one of the change's repositories or its
 * checkout of one: such a link in the change folder is how the change finds it. */
export const linkToCheckout = (
  root: ResolvedRoot,
  links: readonly string[],
): Effect.Effect<string | undefined, never, Changes> =>
  Effect.gen(function* () {
    const change = root.change;
    if (links.length === 0 || root.ref._tag !== "change" || change === undefined) return undefined;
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

/** Why a link on disk may not be where it is, if it may not: it leads nowhere, outside the root,
 * into `.git` or a fenced checkout, to the change's own records or shelves, or to one of the
 * change's repositories. A copy or a move checks the links it carries with this, before and once
 * they are in place: a relative link means something else from its new folder. */
export const linkRefusal = (
  root: ResolvedRoot,
  link: string,
): Effect.Effect<string | undefined, never, Changes> =>
  Effect.gen(function* () {
    // First: a checkout is outside the folder or fenced inside it, and is named as what it is.
    if ((yield* linkToCheckout(root, [link])) !== undefined) return "links to a repository of this change";
    const pointsAt = yield* Effect.promise(() => realpath(link).catch(() => undefined));
    if (pointsAt === undefined) return "links outside its folder";
    const at = placeIn(root, pointsAt);
    if (typeof at !== "string") return "links outside its folder";
    if (storeOwned(root, at)) return "links to the change's own record";
    if (isShelf(root, at)) return "links into the change's shelves";
    return undefined;
  });

/** An entry that is to be moved, copied or deleted as it is: its folder resolved, its own name not
 * followed, so a link is the link. Refused where the root may not show it; for the change's own
 * records — a link to one is as read-only as the record — and its shelves; and, in the change
 * folder, for a link to one of the change's repositories or checkouts. An entry that is only read
 * (`only: "read"`, a copy's source) may be a record or a shelf: what is made of it is checked where
 * it lands. */
export const resolveEntry = (
  root: ResolvedRoot,
  relative: string,
  only?: "read",
): Effect.Effect<
  { readonly target: string; readonly inside: string; readonly info: Stats },
  FileError,
  Changes
> =>
  Effect.gen(function* () {
    const folder = yield* resolveInside(
      root,
      relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : "",
    );
    const target = join(folder.target, basename(relative));
    const inside = placeIn(root, target);
    if (typeof inside !== "string") return yield* badRequest(`${relative}: ${inside.message}`);
    const info = yield* io(relative, () => lstat(target));
    const record = badRequest(`${relative} is the change's own record: it is read-only here`);
    if (only !== "read" && storeOwned(root, inside)) return yield* record;
    if (only !== "read" && isShelf(root, inside)) {
      return yield* badRequest(`${relative}: the change's shelves are managed from the Shelves list`);
    }
    if (only !== "read" && root.ref._tag === "project" && inside === PROJECT_FILE) {
      return yield* badRequest(
        `${relative} is what makes this folder a project: archive the project instead`,
      );
    }
    if (info.isSymbolicLink()) {
      const pointsAt = yield* Effect.promise(() => realpath(target).catch(() => undefined));
      const at = pointsAt === undefined ? undefined : placeIn(root, pointsAt);
      if (typeof at === "string" && storeOwned(root, at)) return yield* record;
      if ((yield* linkToCheckout(root, [target])) !== undefined) {
        return yield* badRequest(`${relative} links to a repository of this change: it stays where it is`);
      }
    }
    return { target, inside, info };
  });

/** The checkout a folder of the change folder holds, if it holds one. */
export const checkoutIn = (root: ResolvedRoot, inside: string): string | undefined =>
  [...root.fenced].find((checkout) => checkout.startsWith(`${inside}/`));
