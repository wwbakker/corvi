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
  rename,
  rm,
  rmdir,
  symlink,
  unlink,
} from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { ConflictError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import type { FilePlaced, FileRootRef } from "@corvi/contracts/files";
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

/** Give an existing file a second name, failing with `EEXIST` when the name is taken: `link` of
 * `node:fs/promises`. The caller supplies it, since whether it works is up to the file system. */
export type HardLink = (existing: string, created: string) => Promise<void>;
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
    // A copy only reads its source: a record or a shelf may be copied out, never moved.
    const source = yield* resolveEntry(root, from, verb === "copied" ? "read" : undefined);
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
        const shown = refused.path === "" ? from : `${from}/${refused.path}`;
        return yield* badRequest(
          `${shown} would ${refused.reason.replace(/^links/, "link")} from ${to}: it is not moved`,
        );
      }
      yield* (yield* Bus).announce("changes");
      return yield* placed(root, to, inside);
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
        const shown = refused.path === "" ? from : `${from}/${refused.path}`;
        return yield* badRequest(
          `${shown} would ${refused.reason.replace(/^links/, "link")} from ${to}: it is not copied`,
        );
      }
    }).pipe(
      Effect.onError(() => unmakeParents(madeParents, target)),
      Effect.ensuring(bus.announce("changes")),
    );
    return yield* placed(root, to, inside);
  });
