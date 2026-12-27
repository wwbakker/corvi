/**
 * The roots the file API works over, each resolved to where it really is and what it allows:
 *
 * - **change**: the change's own folder (its plan, its workflow, its record). Listed from the disk,
 *   without the checkouts inside it — they are their own roots, browsed through git. Its records
 *   (the top-level `*.json` the store writes under its own lock) are read-only, and `shelves/` is
 *   the Shelves list's.
 * - **checkout**: the change's checkout of one repository. Listed as git lists it (tracked files and
 *   untracked ones that are not ignored), so `node_modules`, build output and `.git` never appear.
 *   A rename may be `git mv`; a deletion's question is what git cannot bring back.
 * - **project**: a project's folder (`projects/`). It is a repository, so it follows a checkout's rules;
 *   its `PROJECT.md` is edited here but not moved or deleted, since that file makes it a project.
 * - **workspace**: a workspace's configuration directory beside the config file. A workspace that
 *   is remote is not here: its own server holds its files, and the gateway reaches that server.
 * - **builtin**: the files Corvi ships, read-only and flat: every shipped file at its top, by its
 *   file name, which is its identity (`plan.step.md` is `builtin:plan`).
 *
 * A change's two roots are read-only once the change is finished, a project's once it is archived. Every root is the server's own
 * file system: a remote workspace's roots are served by that workspace's server.
 */
import { readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative as relativeTo, sep } from "node:path";
import { Effect } from "effect";
import {
  BadRequestError,
  NotFoundError,
  type DecodeError,
  type InternalError,
} from "@corvi/contracts/errors";
import type { FileRootRef } from "@corvi/contracts/files";
import { isFinished, type Change } from "@corvi/changes/record";
import { typeOf } from "@corvi/contracts/config-files";
import { builtinFolders } from "../../capabilities/configFiles.ts";
import { Changes } from "../../integrations/api/capabilities.ts";
import { ensureRepository } from "../../projects/server/history.ts";
import { readProject } from "../../projects/server/store.ts";
import { configPath, workspaces } from "../../workspace/server/index.ts";

/** A root as it really is. */
export type ResolvedRoot = {
  readonly ref: FileRootRef;
  /** The directory, symlinks resolved. */
  readonly directory: string;
  /** Places inside it that are not its to show: the change folder's checkouts, `/`-separated. */
  readonly fenced: ReadonlySet<string>;
  /** Why nothing in it may be changed, when nothing may. */
  readonly readOnly: string | undefined;
  /** How a directory's entries are found: git's view of the repository `directory` is, or the disk. */
  readonly listing: "git" | "disk";
  /** The change the root belongs to, for the change and checkout roots. */
  readonly change: Change | undefined;
};

const badRequest = (message: string): BadRequestError => new BadRequestError({ message });

/** Where a directory really is; itself when it cannot be resolved (it is not there yet). */
export const real = (directory: string): Effect.Effect<string> =>
  Effect.promise(() => realpath(directory).catch(() => directory));

/** Every shipped file, by name, with the folder it ships in: what the builtin root lists. Only a
 * folder's own typed files: the shipped folders hold nothing else Corvi reads. */
export const builtinFiles = (): Effect.Effect<
  readonly { readonly name: string; readonly directory: string }[]
> =>
  Effect.promise(async () => {
    const found: { name: string; directory: string }[] = [];
    for (const directory of builtinFolders()) {
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isFile() && typeOf(entry.name) !== undefined) found.push({ name: entry.name, directory });
      }
    }
    return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  });

/** A workspace's configuration directory on this server. */
export const workspaceDirectory = (id: string): string => join(dirname(configPath()), "workspaces", id);

const findChange = (id: string): Effect.Effect<Change, NotFoundError | DecodeError, Changes> =>
  Effect.gen(function* () {
    const change = yield* (yield* Changes).read(id);
    if (!change) return yield* new NotFoundError({ message: `no such change: ${id}` });
    return change;
  });

/** The change's checkout of `repo`, or a 400: the request named a repository this change does not
 * have checked out. */
const checkoutOf = (change: Change, repo: string): Effect.Effect<string, BadRequestError, Changes> =>
  Effect.gen(function* () {
    const worktree = yield* (yield* Changes).checkout(change, repo);
    if (!worktree) return yield* badRequest(`no worktree for ${change.branch} in ${repo}`);
    return worktree;
  });

/** The change's checkouts that live inside `folder`, as `/`-separated paths relative to it. An
 * in-place checkout, which the folder only links to, is not inside it. */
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

const finishedReason = (change: Change): string | undefined =>
  isFinished(change) ? "this change is finished: its files are read-only" : undefined;

/** Refuses a workspace this server does not have, or whose files another server holds. */
const localWorkspace = (id: string): Effect.Effect<void, BadRequestError | NotFoundError> =>
  Effect.gen(function* () {
    const workspace = workspaces().find((w) => w.id === id);
    if (!workspace) return yield* new NotFoundError({ message: `no such workspace: ${id}` });
    if (workspace.remote) {
      return yield* badRequest(`${id} is a remote workspace: its own server holds its files`);
    }
  });

/** The root a reference names, resolved; the builtin root resolves to its folder of folders. */
export const resolveRoot = (
  ref: FileRootRef,
): Effect.Effect<ResolvedRoot, BadRequestError | NotFoundError | DecodeError | InternalError, Changes> =>
  Effect.gen(function* () {
    switch (ref._tag) {
      case "change": {
        const change = yield* findChange(ref.change);
        const folder = yield* (yield* Changes).directory(change);
        if (!folder) return yield* badRequest(`${change.id} has no folder`);
        const directory = yield* real(folder);
        return {
          ref,
          directory,
          fenced: yield* checkoutsInside(change, directory),
          readOnly: finishedReason(change),
          listing: "disk",
          change,
        };
      }
      case "checkout": {
        const change = yield* findChange(ref.change);
        return {
          ref,
          directory: yield* real(yield* checkoutOf(change, ref.repo)),
          fenced: new Set<string>(),
          readOnly: finishedReason(change),
          listing: "git",
          change,
        };
      }
      case "project": {
        yield* localWorkspace(ref.workspace);
        const { path, archived } = yield* readProject(ref.workspace, ref.project);
        const directory = yield* real(path);
        return {
          ref,
          directory,
          fenced: new Set<string>(),
          readOnly: archived ? "this project is archived: its files are read-only" : undefined,
          // A folder made by hand is no repository until Corvi makes it one.
          listing: (yield* ensureRepository(directory)) ? "git" : "disk",
          change: undefined,
        };
      }
      case "workspace": {
        yield* localWorkspace(ref.workspace);
        return {
          ref,
          directory: yield* real(workspaceDirectory(ref.workspace)),
          fenced: new Set<string>(),
          readOnly: undefined,
          listing: "disk",
          change: undefined,
        };
      }
      case "builtin":
        return {
          ref,
          directory: "",
          fenced: new Set<string>(),
          readOnly: "the shipped files are read-only: copy one to change it",
          listing: "disk",
          change: undefined,
        };
    }
  });

/** Where a builtin path really lives: the folder that ships the file of that name, as a root of
 * its own, and the name inside it. The root has no folders: any other path is not there. */
export const builtinPart = (
  root: ResolvedRoot,
  relative: string,
): Effect.Effect<{ readonly root: ResolvedRoot; readonly relative: string }, NotFoundError> =>
  Effect.gen(function* () {
    const file = (yield* builtinFiles()).find((one) => one.name === relative);
    if (!file) return yield* new NotFoundError({ message: `${relative} is not there` });
    return { root: { ...root, directory: yield* real(file.directory) }, relative };
  });
