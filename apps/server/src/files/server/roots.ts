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
 * - **workspace**: a workspace's configuration directory beside the config file. A workspace that
 *   is remote is not here: its own server holds its files, and the gateway reaches that server.
 * - **global**: the configuration folders beside the config file (`actions/`, `harnesses/`, …),
 *   until Global goes (epic part 4). Nothing else beside the config file is its: not the file
 *   itself, not the workspaces' folders.
 * - **builtin**: the files Corvi ships, read-only, one folder per kind they belong to.
 *
 * A change's two roots are read-only once the change is finished. Every root is the server's own
 * file system: a remote workspace's roots are served by that workspace's server.
 */
import { mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative as relativeTo, sep } from "node:path";
import { Effect } from "effect";
import { BadRequestError, NotFoundError, type DecodeError } from "@corvi/contracts/errors";
import type { FileRootRef } from "@corvi/contracts/files";
import { builtinActionsDir } from "@corvi/actions/node";
import { builtinHarnessProfilesDir, builtinSubagentProfilesDir } from "@corvi/agents/node";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "@corvi/change-workflow/node";
import { isFinished, type Change } from "@corvi/changes/record";
import { Changes } from "../../integrations/api/capabilities.ts";
import { GLOBAL_FOLDERS } from "../../capabilities/configFiles.ts";
import { configPath, workspaces } from "../../workspace/server/index.ts";

/** A root as it really is. */
export type ResolvedRoot = {
  readonly ref: FileRootRef;
  /** The directory, symlinks resolved. */
  readonly directory: string;
  /** Places inside it that are not its to show: the change folder's checkouts, `/`-separated. */
  readonly fenced: ReadonlySet<string>;
  /** The only top-level folders that are its (Global's five, beside the config file's own
   * records); all of it when absent. */
  readonly topLevel?: ReadonlySet<string>;
  /** Why nothing in it may be changed, when nothing may. */
  readonly readOnly: string | undefined;
  /** How a directory's entries are found: git's view of a checkout, or the disk. */
  readonly listing: "git" | "disk";
  /** The change the root belongs to, for the change and checkout roots. */
  readonly change: Change | undefined;
};

const badRequest = (message: string): BadRequestError => new BadRequestError({ message });

/** Where a directory really is; itself when it cannot be resolved (it is not there yet). */
export const real = (directory: string): Effect.Effect<string> =>
  Effect.promise(() => realpath(directory).catch(() => directory));

/** The shipped files' folders, as the builtin root shows them: one per kind. */
export const builtinFolders = (): readonly { readonly name: string; readonly directory: string }[] => [
  { name: "actions", directory: builtinActionsDir() },
  { name: "harness-profiles", directory: builtinHarnessProfilesDir() },
  { name: "subagents", directory: builtinSubagentProfilesDir() },
  { name: "workflow-steps", directory: builtinWorkflowStepsDir() },
  { name: "workflow-templates", directory: builtinWorkflowTemplatesDir() },
];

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
export const checkoutOf = (change: Change, repo: string): Effect.Effect<string, BadRequestError, Changes> =>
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

/** The root a reference names, resolved; the builtin root resolves to its folder of folders. */
export const resolveRoot = (
  ref: FileRootRef,
): Effect.Effect<ResolvedRoot, BadRequestError | NotFoundError | DecodeError, Changes> =>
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
      case "workspace": {
        const workspace = workspaces().find((w) => w.id === ref.workspace);
        if (!workspace) return yield* new NotFoundError({ message: `no such workspace: ${ref.workspace}` });
        if (workspace.remote) {
          return yield* badRequest(`${ref.workspace} is a remote workspace: its own server holds its files`);
        }
        return {
          ref,
          directory: yield* real(workspaceDirectory(ref.workspace)),
          fenced: new Set<string>(),
          readOnly: undefined,
          listing: "disk",
          change: undefined,
        };
      }
      case "global": {
        const directory = yield* real(dirname(configPath()));
        yield* Effect.promise(() =>
          Promise.all(
            GLOBAL_FOLDERS.map((folder) => mkdir(join(directory, folder), { recursive: true })),
          ).catch(() => undefined),
        );
        return {
          ref,
          directory,
          fenced: new Set<string>(),
          topLevel: new Set<string>(GLOBAL_FOLDERS),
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

/** Where a builtin path really lives: the folder of its first segment, as a root of its own, and
 * the rest of the path inside it. "" (the root of folders) is none. */
export const builtinPart = (
  root: ResolvedRoot,
  relative: string,
): Effect.Effect<
  { readonly root: ResolvedRoot; readonly relative: string; readonly prefix: string },
  NotFoundError
> =>
  Effect.gen(function* () {
    const [first, ...rest] = relative.split("/");
    const folder = builtinFolders().find((f) => f.name === first);
    if (!folder) return yield* new NotFoundError({ message: `${relative} is not there` });
    return {
      root: { ...root, directory: yield* real(folder.directory) },
      relative: rest.join("/"),
      prefix: folder.name,
    };
  });
