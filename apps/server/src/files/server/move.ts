/**
 * The file API's move: one file or folder to another name, folder or root of its change. How it gets
 * there depends on the two places (a hard link, a rename, a rename by case, `git mv`, or a copy and a
 * delete); whichever it is, nothing is written over, and an entry whose links may not be where they
 * land is back where it was.
 */
import { lstat, rm, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { Effect } from "effect";
import { ConflictError, InternalError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import type { FilePlaced, FileRootRef } from "@corvi/contracts/files";
import { Repositories } from "@corvi/repositories";
import { Bus } from "../../integrations/api/capabilities.ts";
import { repositoriesOverShell } from "../../change/lifecycle-layer.ts";
import {
  badRequest,
  exclusive,
  io,
  linkRefusal,
  linkToCheckout,
  resolveNew,
  type FileError,
} from "./confine.ts";
import { type Needs, surveyFolder, writable } from "./common.ts";
import {
  makeParents,
  misplacedLink,
  placeCopy,
  placed,
  planCopy,
  sourceAndTarget,
  targetRootOf,
  unmakeParents,
  type CopyFile,
  type CopyPlan,
} from "./place.ts";
import { checkoutOf, type ResolvedRoot } from "./roots.ts";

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

/** A path as the disk names it, and as its root does. */
type Place = { readonly target: string; readonly inside: string };

/** A move that may be made: both ends resolved and checked, the folders on the way there. */
type Move = {
  readonly root: ResolvedRoot;
  readonly targetRoot: ResolvedRoot;
  readonly from: string;
  readonly to: string;
  readonly source: Place;
  readonly target: Place;
  readonly isFolder: boolean;
  /** The new name is the old one in another case, and the file system takes the two for one. */
  readonly sameByCase: boolean;
  /** The links that have to be fine where they land (`carriedLinks`). */
  readonly carried: readonly string[];
};

/**
 * Rename (or move) one file or folder, within its root or to another root of its change. The entry is
 * moved as it is: a symlink stays a link, pointing where it did.
 *
 * Within a checkout this is the file system's rename unless `git` is asked for: then it is `git mv`,
 * the rename staged, which git refuses for a path it does not track. Between two roots git sees a
 * deletion in one and a new file in the other, to commit like any change.
 */
export const movePath = (
  ref: FileRootRef,
  body: {
    readonly from: string;
    readonly to: string;
    readonly toRoot?: FileRootRef | undefined;
    readonly git?: boolean | undefined;
  },
  renaming: Renaming,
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
    const carried = yield* carriedLinks(root, source.target, from, isFolder, source.info.isSymbolicLink());
    const move: Move = {
      root,
      targetRoot,
      from,
      to,
      source,
      target: { target, inside },
      isFolder,
      sameByCase,
      carried,
    };
    const madeParents = yield* makeParents(to, target);
    yield* (body.git ? moveByGit(move) : moveOnDisk(move, renaming)).pipe(
      Effect.onError(() => unmakeParents(madeParents, target)),
    );
    yield* (yield* Bus).announce("changes");
    return yield* placed(targetRoot, to, inside);
  });

/** `git mv`, within the checkout that is the move's root. */
const moveByGit = (move: Move): Effect.Effect<void, FileError, Needs> =>
  Effect.gen(function* () {
    const { root, source, target } = move;
    if (root.ref._tag !== "checkout" || root.change === undefined)
      return yield* badRequest("git mv is for a checkout's files");
    const directory = AbsolutePath.make(yield* checkoutOf(root.change, root.ref.repo));
    const step: RenameStep<Needs> = (from, to) =>
      Effect.gen(function* () {
        yield* (yield* Repositories).movePath({ directory, from, to });
      }).pipe(
        Effect.mapError((error) => badRequest(error.message)),
        Effect.provide(repositoriesOverShell),
      );
    const way = wayOf(move, step);
    yield* way(source.inside, target.inside);
    yield* linksFit(move).pipe(Effect.tapError(() => way(target.inside, source.inside)));
  });

/**
 * The file system's own move. A file is hard-linked to its new name, which fails when the name is
 * taken, and then unlinked from the old one; a folder (and a file where the file system cannot
 * hard-link) is renamed after the new name is seen to be free — a narrow race, taken knowingly. A new
 * name that differs only in case goes by `renameByCase`, and an entry that goes to another file system
 * by `moveByCopy`.
 */
const moveOnDisk = (
  move: Move,
  { link, rename, copyFile }: Renaming,
): Effect.Effect<void, FileError | ConflictError, Needs | Bus> =>
  Effect.gen(function* () {
    const source = move.source.target;
    const target = move.target.target;
    const way = wayOf(move, (from, to) => io(move.from, () => rename(from, to)));
    if (move.sameByCase) yield* way(source, target);
    else if (move.isFolder || !(yield* linkOver(move, link))) {
      if (yield* lexists(target)) return yield* new ConflictError({ message: `${move.to} is there already` });
      const across = move.targetRoot !== move.root;
      const renamed = yield* io(move.from, () =>
        rename(source, target).then(
          () => true,
          (cause: unknown) => {
            if (across && (cause as NodeJS.ErrnoException | undefined)?.code === "EXDEV") return false;
            throw cause;
          },
        ),
      );
      // It checks the links itself, before the source goes: there is no renaming it back.
      if (!renamed) return yield* moveByCopy(move, copyFile);
    }
    yield* linksFit(move).pipe(Effect.tapError(() => way(target, source)));
  });

/** Refuse a move whose links, now in place, may not be where they are. */
const linksFit = (move: Move): Effect.Effect<void, FileError, Needs> =>
  Effect.gen(function* () {
    const refused = yield* misplacedLink(move.targetRoot, move.target.target, move.carried);
    if (refused === undefined) return;
    const shown = refused.path === "" ? move.from : `${move.from}/${refused.path}`;
    return yield* badRequest(
      `${shown} would ${refused.reason.replace(/^links/, "link")} from ${move.to}: it is not moved`,
    );
  });

/** One rename, from one path to another: the file system's or git's. */
type RenameStep<R> = (from: string, to: string) => Effect.Effect<void, FileError, R>;

/** How a move renames, there and back: in one step, or by way of another name. */
const wayOf = <R>(move: Move, step: RenameStep<R>): RenameStep<R> =>
  move.sameByCase ? (from, to) => renameByCase(step, from, to) : step;

/** Rename an entry to a name that differs only in case, with `step` doing each rename: by way of a
 * name of its own beside it. Where the two names are one to the file system, a direct rename may
 * succeed and change nothing, and git takes a folder for a move into itself. When the second step
 * fails the old name is put back, or the answer says what the entry is called now. */
const renameByCase = <R>(
  step: RenameStep<R>,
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

/** Whether an errno says the file system cannot hard-link here, so a rename has to go without the
 * link's no-clobber guarantee. */
const cannotLink = (cause: unknown): boolean =>
  ["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EMLINK"].includes(
    (cause as NodeJS.ErrnoException | undefined)?.code ?? "",
  );

/** Move a file by a second name: linked to the new one, then unlinked from the old. Answers false,
 * with nothing done, where the file system cannot link. */
const linkOver = (move: Move, link: Renaming["link"]): Effect.Effect<boolean, FileError | ConflictError> =>
  Effect.gen(function* () {
    const linked = yield* exclusive(move.to, () =>
      link(move.source.target, move.target.target).then(
        () => true,
        (cause: unknown) => {
          if (cannotLink(cause)) return false;
          throw cause;
        },
      ),
    );
    if (linked) yield* io(move.from, () => dropOldName(move.source.target, move.target.target));
    return linked;
  });

/** Remove a file's old name once it has its new one, linked or copied. When the old name cannot go,
 * the new one does, so a failed move leaves the file as it was; an old name that is gone already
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
 * back; and so is one whose source changed meanwhile, since deleting that would lose the change. A
 * file whose source cannot be deleted stays where it was. A folder's copy stays instead, since part of
 * the source may be gone by then, and the answer says that both are there.
 */
const moveByCopy = (
  move: Move,
  copyFile: CopyFile,
): Effect.Effect<void, FileError | ConflictError, Needs | Bus> =>
  Effect.gen(function* () {
    const { root, from, to } = move;
    const source = move.source.target;
    const target = move.target.target;
    const before = yield* stampOf(root, source, from);
    yield* placeCopy(before.plan, source, target, to, copyFile).pipe(
      Effect.andThen(linksFit(move)),
      Effect.andThen(
        Effect.gen(function* () {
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
    if (!move.isFolder) return yield* io(from, () => dropOldName(source, target));
    const bus = yield* Bus;
    yield* io("the old folder", () => rm(source, { recursive: true })).pipe(
      Effect.tapError(() => bus.announce("changes")),
      Effect.mapError((error) =>
        badRequest(`${from} was copied whole to ${to}, but not all of it could be deleted: ${error.message}`),
      ),
    );
  });
