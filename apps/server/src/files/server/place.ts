/**
 * The file API's operations that put something somewhere in a root: create, move and copy. None
 * writes over what is there, and a move or a copy whose links would lead anywhere a link may not
 * is taken back. Every change is announced on the bus (`changes`), so open pages read again.
 */
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  rm,
  rmdir,
  symlink,
  unlink,
} from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { Effect } from "effect";
import { ConflictError, InternalError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import { rootQuery, type FilePlaced, type FileRootRef } from "@corvi/contracts/files";
import { Repositories } from "@corvi/repositories";
import { Bus } from "../../integrations/api/capabilities.ts";
import { repositoriesOverShell } from "../../change/lifecycle-layer.ts";
import {
  badRequest,
  checkoutIn,
  exclusive,
  io,
  linkToCheckout,
  placeIn,
  linkRefusal,
  relativeInside,
  resolveEntry,
  resolveNew,
  type FileError,
} from "./confine.ts";
import { checkoutOf, workspaceDirectory, type ResolvedRoot } from "./roots.ts";
import { type Needs, writable, surveyFolder } from "./common.ts";

/** How a move is made: `link`, `rename` and `copyFile` of `node:fs/promises`. The caller supplies
 * them, since whether they work is up to the file system. */
export type Renaming = {
  /** Give an existing file a second name, failing with `EEXIST` when the name is taken. */
  readonly link: (existing: string, created: string) => Promise<void>;
  /** Fails with `EXDEV` from one file system to another. */
  readonly rename: (from: string, to: string) => Promise<void>;
  /** Copies a file with its mode; with `COPYFILE_EXCL`, fails with `EEXIST` when `to` is taken. */
  readonly copyFile: CopyFile;
};
type CopyFile = (from: string, to: string, mode: number) => Promise<void>;

/** The root a move or a copy puts something in: the source's own, or another root of the same
 * change — its folder or a checkout. Nothing goes between two changes, or in or out of a
 * workspace's folder or the shipped files. */
const targetRootOf = (
  root: ResolvedRoot,
  to: FileRootRef | undefined,
): Effect.Effect<ResolvedRoot, FileError, Needs> =>
  Effect.gen(function* () {
    if (to === undefined || rootQuery(to).toString() === rootQuery(root.ref).toString()) return root;
    const changeOf = (ref: FileRootRef): string | undefined =>
      ref._tag === "change" || ref._tag === "checkout" ? ref.change : undefined;
    if (changeOf(to) === undefined || changeOf(to) !== changeOf(root.ref))
      return yield* badRequest("files go from one folder to another only within one change");
    return yield* writable(to);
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

/** Make the folders on the way to `target`, answering the first one it made (none when they were
 * all there): what a copy or move that fails takes back with it. */
const makeParents = (relative: string, target: string): Effect.Effect<string | undefined, FileError> =>
  io(dirname(relative) === "." ? "the folder" : dirname(relative), () =>
    mkdir(dirname(target), { recursive: true }),
  );

/** Take back the folders a failed copy or move made on its way to `target`: each, from the
 * deepest up to `made`, only while it is empty, so nothing put there meanwhile goes with it. */
const unmakeParents = (made: string | undefined, target: string): Effect.Effect<void> =>
  made === undefined
    ? Effect.void
    : Effect.promise(async () => {
        for (let folder = dirname(target); ; folder = dirname(folder)) {
          if (
            !(await rmdir(folder).then(
              () => true,
              () => false,
            ))
          )
            return;
          if (folder === made || folder.length <= made.length) return;
        }
      });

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

/** A path as the disk names it, and as its root does. */
type Place = { readonly target: string; readonly inside: string };

type RenameStep<E, R> = (from: string, to: string) => Effect.Effect<void, E, R>;

/** Rename an entry to a name that differs only in case, with `step` doing each rename: by way of a
 * name of its own beside it. Where the two names are one to the file system, a direct rename may
 * succeed and change nothing, and git takes a folder for a move into itself. When the second step
 * fails the old name is put back, or the answer says what the entry is called now. */
const renameByCase = <R>(
  step: RenameStep<FileError, R>,
  from: string,
  to: string,
): Effect.Effect<void, FileError, R> => {
  const name = `.renaming-${randomUUID()}`;
  const between = `${from.slice(0, from.length - basename(from).length)}${name}`;
  return step(from, between).pipe(
    Effect.andThen(
      step(between, to).pipe(
        Effect.catch((error) =>
          step(between, from).pipe(
            Effect.mapError(
              () =>
                new InternalError({
                  message: `${error.message}; its old name could not be put back: it is now ${name}, in the same folder`,
                }),
            ),
            Effect.andThen(Effect.fail(error)),
          ),
        ),
      ),
    ),
  );
};

/** Remove a file's old name once it is hard-linked to its new one. When the old name cannot go, the
 * new one does, so a failed rename leaves the file as it was; an old name that is gone already
 * leaves the new one as the only name the file has, which stays. */
const dropOldName = async (old: string, created: string): Promise<void> => {
  try {
    await unlink(old);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
    await unlink(created).catch(() => undefined);
    throw cause;
  }
};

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
  targetRoot: ResolvedRoot,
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
    // A copy only reads its source: a record or a shelf may be copied out, never moved.
    const source = yield* resolveEntry(root, from, verb === "copied" ? "read" : undefined);
    const isFolder = source.info.isDirectory();
    const checkout = isFolder ? checkoutIn(root, source.inside) : undefined;
    if (checkout !== undefined)
      return yield* badRequest(`${from} holds the checkout ${checkout}: it is not ${verb} from here`);
    if (isFolder && targetRoot === root && to.startsWith(`${from}/`))
      return yield* badRequest(`${from} cannot go into itself`);
    return { from, to, source, isFolder };
  });

/**
 * Rename (or move) one file or folder, within its root or to another root of its change. The entry is renamed as it is — a symlink
 * stays a link, pointing where it did. Nothing already at the new path is ever written over: a
 * file is hard-linked to its new name, which fails when the name is taken, and then unlinked from
 * the old one; a folder (and a file where the file system cannot hard-link) is renamed after the
 * new name is seen to be free — a narrow race, taken knowingly. A new name that differs only in
 * case, where the file system takes the two for one, goes by `renameByCase`.
 *
 * Within a checkout this is the file system's rename unless `git` is asked for: then it is `git mv`,
 * the rename staged, which git refuses for a path it does not track. Between two roots git sees a
 * deletion in one and a new file in the other, to commit like any change. Where the two are on
 * different file systems it is a copy and then a delete (`moveByCopy`).
 */
export const movePath = (
  ref: FileRootRef,
  body: {
    readonly from: string;
    readonly to: string;
    readonly toRoot?: FileRootRef | undefined;
    readonly git?: boolean | undefined;
  },
  { link: hardLink, rename, copyFile: copyOne }: Renaming,
): Effect.Effect<FilePlaced, FileError | ConflictError, Needs | Bus> =>
  Effect.gen(function* () {
    const root = yield* writable(ref);
    if (body.git && ref._tag !== "checkout") return yield* badRequest("git mv is for a checkout's files");
    const targetRoot = yield* targetRootOf(root, body.toRoot);
    const across = targetRoot !== root;
    if (body.git && across) return yield* badRequest("git mv stays within one checkout");
    const { from, to, source, isFolder } = yield* sourceAndTarget(root, targetRoot, body, "moved");
    if (!across && from === to) return yield* placed(root, to, source.inside);
    const { target, inside, sameByCase } = yield* resolveNew(targetRoot, to, source);
    if (isFolder && !across && inside.startsWith(`${source.inside}/`))
      return yield* badRequest(`${from} cannot go into itself`);
    // What the move carries: a folder holding a repository of its own, or a link to one of the
    // change's repositories, stays; the links that are fine where they are must still be fine
    // where they land, checked once they are there.
    const carried = yield* carriedLinks(root, source.target, from, isFolder, source.info.isSymbolicLink());
    const madeParents = yield* makeParents(to, target);
    // Whatever fails from here takes back the folders made on the way.
    return yield* Effect.gen(function* () {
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
      const renameFrom = (old: Place, created: Place): Effect.Effect<void, FileError, Needs> => {
        const step: RenameStep<FileError, Needs> = body.git
          ? gitMove
          : (a, b) => io(from, () => rename(a, b));
        const key = body.git ? "inside" : "target";
        return sameByCase ? renameByCase(step, old[key], created[key]) : step(old[key], created[key]);
      };
      const undo = renameFrom({ target, inside }, source);
      if (body.git || sameByCase) {
        yield* renameFrom(source, { target, inside });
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
        if (linked) yield* io(from, () => dropOldName(source.target, target));
        else {
          if (yield* lexists(target)) return yield* new ConflictError({ message: `${to} is there already` });
          const renamed = yield* io(from, () =>
            rename(source.target, target).then(
              () => true,
              (cause: unknown) => {
                if (across && (cause as NodeJS.ErrnoException | undefined)?.code === "EXDEV") return false;
                throw cause;
              },
            ),
          );
          if (!renamed) {
            // It checks the links itself, before the source goes: there is no renaming it back.
            yield* moveByCopy({
              root,
              targetRoot,
              source: source.target,
              target,
              from,
              to,
              isFolder,
              carried,
              copyOne,
            });
            yield* (yield* Bus).announce("changes");
            return yield* placed(targetRoot, to, inside);
          }
        }
      }
      const refused = yield* misplacedLink(targetRoot, target, carried);
      if (refused !== undefined) {
        yield* undo;
        const shown = refused.path === "" ? from : `${from}/${refused.path}`;
        return yield* badRequest(
          `${shown} would ${refused.reason.replace(/^links/, "link")} from ${to}: it is not moved`,
        );
      }
      yield* (yield* Bus).announce("changes");
      return yield* placed(targetRoot, to, inside);
    }).pipe(Effect.onError(() => unmakeParents(madeParents, target)));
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
 * fenced checkout, or a link to one of the change's repositories. A move takes every link as it is
 * (`carriedLinks` has refused those that stay), and is refused for what cannot be copied (a socket,
 * a pipe), which the delete after it would lose. */
const planCopy = (
  root: ResolvedRoot,
  source: string,
  from: string,
  verb: "moved" | "copied" = "copied",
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
          if (refused !== undefined && verb === "copied")
            return yield* badRequest(`${shown} ${refused}: it is not copied`);
          plan.links.push({ path, to: yield* io(shown, () => readlink(at)) });
        } else if (info.isDirectory()) {
          const inside = placeIn(root, at);
          if (typeof inside !== "string") return yield* badRequest(`${shown}: ${inside.message}`);
          plan.folders.push(path);
          for (const name of yield* io(shown, () => readdir(at))) {
            if (name === ".git")
              return yield* badRequest(`${shown} is a repository of its own: it is not ${verb}`);
            yield* visit(path === "" ? name : `${path}/${name}`);
          }
        } else if (info.isFile()) plan.files.push(path);
        else if (verb === "moved")
          return yield* badRequest(`${shown} is neither a file, a folder nor a link: it is not moved`);
      });
    yield* visit("");
    return plan;
  });

/** Make what `plan` holds of `source` at `target`, nothing written over: each folder made without
 * `recursive`, each file copied with `COPYFILE_EXCL` and its mode, each link made as the link it is. */
const placeCopy = (
  plan: CopyPlan,
  source: string,
  target: string,
  to: string,
  copyOne: CopyFile = copyFile,
): Effect.Effect<void, FileError | ConflictError> =>
  Effect.gen(function* () {
    const shown = (path: string): string => (path === "" ? to : `${to}/${path}`);
    for (const folder of plan.folders) yield* exclusive(shown(folder), () => mkdir(join(target, folder)));
    for (const file of plan.files)
      yield* exclusive(shown(file), () =>
        copyOne(join(source, file), join(target, file), constants.COPYFILE_EXCL),
      );
    for (const link of plan.links)
      yield* exclusive(shown(link.path), () => symlink(link.to, join(target, link.path)));
  });

/** Every entry of a plan as it is on disk now: what changes when any of it is written, made or
 * taken away. */
const stampOf = (
  root: ResolvedRoot,
  source: string,
  from: string,
): Effect.Effect<{ readonly plan: CopyPlan; readonly stamp: string }, FileError, Needs> =>
  Effect.gen(function* () {
    const plan = yield* planCopy(root, source, from, "moved");
    const files = yield* io(from, () =>
      Promise.all(
        plan.files.map(async (file) => {
          const info = await lstat(join(source, file));
          return [file, info.size, info.mtimeMs, info.ctimeMs];
        }),
      ),
    );
    return { plan, stamp: JSON.stringify([plan.folders, files, plan.links]) };
  });

/**
 * A move to another file system, where nothing can be renamed: the copy is made and checked whole
 * before the source goes. A copy that fails, or whose links may not be where they land, is taken
 * back; and so is one whose source changed meanwhile, since deleting that would lose the change.
 */
const moveByCopy = (move: {
  readonly root: ResolvedRoot;
  readonly targetRoot: ResolvedRoot;
  readonly source: string;
  readonly target: string;
  readonly from: string;
  readonly to: string;
  readonly isFolder: boolean;
  /** The links that have to be fine where they land (`carriedLinks`). */
  readonly carried: readonly string[];
  readonly copyOne: CopyFile;
}): Effect.Effect<void, FileError | ConflictError, Needs> =>
  Effect.gen(function* () {
    const { root, targetRoot, source, target, from, to } = move;
    const before = yield* stampOf(root, source, from);
    yield* placeCopy(before.plan, source, target, to, move.copyOne).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const refused = yield* misplacedLink(targetRoot, target, move.carried);
          if (refused !== undefined) {
            const shown = refused.path === "" ? from : `${from}/${refused.path}`;
            return yield* badRequest(
              `${shown} would ${refused.reason.replace(/^links/, "link")} from ${to}: it is not moved`,
            );
          }
          if ((yield* stampOf(root, source, from)).stamp !== before.stamp)
            return yield* new ConflictError({
              message: `${from} changed while it was moved: it is not moved`,
            });
        }),
      ),
      // Something that took the name first is not this copy's to take back.
      Effect.tapError((error) =>
        error._tag === "ConflictError" && error.message === `${to} is there already`
          ? Effect.void
          : Effect.promise(() => rm(target, { recursive: true, force: true })),
      ),
    );
    yield* io(from, () => (move.isFolder ? rm(source, { recursive: true }) : unlink(source)));
  });

/**
 * Copy a file, or a folder and everything in it, within its root or to another root of its change.
 * Nothing at the target is ever written over, files keep their mode, and a link inside the root is
 * copied as the link it is. A copy that would carry anything out of the root is refused before
 * anything is written, and one whose links, once placed, lead anywhere a link may not is taken back
 * whole; one that fails halfway otherwise leaves what it copied.
 */
export const copyPath = (
  ref: FileRootRef,
  body: { readonly from: string; readonly to: string; readonly toRoot?: FileRootRef | undefined },
): Effect.Effect<FilePlaced, FileError | ConflictError, Needs | Bus> =>
  Effect.gen(function* () {
    const root = yield* writable(ref);
    const targetRoot = yield* targetRootOf(root, body.toRoot);
    const across = targetRoot !== root;
    const { from, to, source, isFolder } = yield* sourceAndTarget(root, targetRoot, body, "copied");
    if (!across && from === to) return yield* new ConflictError({ message: `${to} is there already` });
    const { target, inside } = yield* resolveNew(targetRoot, to);
    if (isFolder && !across && inside.startsWith(`${source.inside}/`))
      return yield* badRequest(`${from} cannot go into itself`);
    const plan = yield* planCopy(root, source.target, from);
    const madeParents = yield* makeParents(to, target);
    const bus = yield* Bus;
    yield* Effect.gen(function* () {
      yield* placeCopy(plan, source.target, target, to);
      // A relative link means something else from its new folder, and links placed beside each
      // other can lead through one another: each is checked where it really is now, and a copy
      // with one that may not be there is taken back whole. The target was not there before.
      const refused = yield* misplacedLink(
        targetRoot,
        target,
        plan.links.map((link) => link.path),
      );
      if (refused !== undefined) {
        yield* io(to, () => rm(target, { recursive: true, force: true }));
        const shown = refused.path === "" ? from : `${from}/${refused.path}`;
        return yield* badRequest(
          `${shown} would ${refused.reason.replace(/^links/, "link")} from ${to}: it is not copied`,
        );
      }
    }).pipe(
      Effect.onError(() => unmakeParents(madeParents, target)),
      Effect.ensuring(bus.announce("changes")),
    );
    return yield* placed(targetRoot, to, inside);
  });
