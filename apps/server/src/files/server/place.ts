/**
 * The file API's operations that make something new in a root, create and copy, with what a copy
 * shares with a move (`move.ts`). None writes over what is there, and a copy whose links would lead
 * anywhere a link may not is taken back. Every change is announced on the bus (`changes`), so open pages read again.
 */
import { copyFile, lstat, mkdir, open, readdir, readlink, rm, rmdir, symlink } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { ConflictError } from "@corvi/contracts/errors";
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
  placeIn,
  linkRefusal,
  relativeInside,
  resolveEntry,
  resolveNew,
  type FileError,
} from "./confine.ts";
import { checkoutOf, workspaceDirectory, type ResolvedRoot } from "./roots.ts";
import { type Needs, writable } from "./common.ts";

export type CopyFile = (from: string, to: string, mode: number) => Promise<void>;

/** The root a move or a copy puts something in: the source's own, or another root of the same
 * change — its folder or a checkout. Nothing goes between two changes, or in or out of a
 * workspace's folder or the shipped files. */
export const targetRootOf = (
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
export const placed = (
  root: ResolvedRoot,
  file: string,
  inside: string,
): Effect.Effect<FilePlaced, never, Needs> =>
  Effect.map(ignoredIn(root, inside), (ignored) => (ignored ? { file, ignored } : { file }));

/** Make the folders on the way to `target`, answering the first one it made (none when they were
 * all there): what a copy or move that fails takes back with it. */
export const makeParents = (relative: string, target: string): Effect.Effect<string | undefined, FileError> =>
  io(dirname(relative) === "." ? "the folder" : dirname(relative), () =>
    mkdir(dirname(target), { recursive: true }),
  );

/** Take back the folders a failed copy or move made on its way to `target`: each, from the
 * deepest up to `made`, only while it is empty, so nothing put there meanwhile goes with it. */
export const unmakeParents = (made: string | undefined, target: string): Effect.Effect<void> =>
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

/** The source and target of a move or a copy, checked alike: the source as it is, not the root, not
 * a folder holding a checkout; the target new, not reserved, not inside the source. */
export const sourceAndTarget = (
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

/** The first of `links` (relative to `placed`, "" for `placed` itself) that may not be where it
 * now is, and why. */
export const misplacedLink = (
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

export type CopyPlan = {
  readonly folders: string[];
  readonly files: string[];
  readonly links: { path: string; to: string }[];
};

/** What copying `source` takes, relative to it, refused before anything is written when it would
 * carry something out of the root: a link that resolves outside it (or nowhere), a `.git`, a
 * fenced checkout, or a link to one of the change's repositories. A move takes every link as it is
 * (`carriedLinks` has refused those that stay), and is refused for what cannot be copied (a socket,
 * a pipe), which the delete after it would lose. */
export const planCopy = (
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
export const placeCopy = (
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
