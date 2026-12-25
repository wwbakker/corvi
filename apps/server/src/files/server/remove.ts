/**
 * The file API's delete: what deleting a path would lose, for the page to ask about first, and the
 * delete itself, against the assessment the user said yes to. Announced on the bus (`changes`).
 */
import { lstat, rm, unlink } from "node:fs/promises";
import { join, relative as relativeTo } from "node:path";
import { Effect } from "effect";
import { ConflictError, type BadRequestError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import type { DeletionAssessment, FileRootRef, LostPath } from "@corvi/contracts/files";
import { Repositories } from "@corvi/repositories";
import { Bus } from "../../integrations/api/capabilities.ts";
import { repositoriesOverShell } from "../../change/lifecycle-layer.ts";
import { textRevision } from "../../capabilities/files.ts";
import {
  badRequest,
  checkoutIn,
  io,
  linkToCheckout,
  relativeInside,
  resolveEntry,
  type FileError,
} from "./confine.ts";
import { checkoutOf, resolveRoot, type ResolvedRoot } from "./roots.ts";
import { type Needs, gitError, surveyFolder } from "./common.ts";

/** The most lost paths a deletion's question names; the rest are counted. */
export const LOST_LIMIT = 20;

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
