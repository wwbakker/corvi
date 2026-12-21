/**
 * What the file API's operations share: the capabilities they need, the refusal of a read-only
 * root, git's errors in the API's words, and the survey of a folder a move or a delete takes.
 */
import { remotePlaceOf, type RemotePlace } from "../../workers/server/homes.ts";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { BadRequestError } from "@corvi/contracts/errors";
import type { FileRootRef } from "@corvi/contracts/files";
import { Changes } from "../../integrations/api/capabilities.ts";
import { badRequest, type FileError } from "./confine.ts";
import { resolveRoot, type ResolvedRoot } from "./roots.ts";

export type Needs = Changes;

/** A root a request may change: refused, before anything is looked at, when it is read-only. */
export const writable = (
  ref: FileRootRef,
  options: { readonly away?: boolean } = {},
): Effect.Effect<ResolvedRoot, FileError, Needs> =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(ref);
    if (root.readOnly) return yield* badRequest(root.readOnly);
    // Reading and saving a file reach a checkout on another machine; nothing else does yet.
    if (options.away !== true && awayPlace(root, "") !== undefined)
      return yield* badRequest(
        "the checkout is on a worker of another machine: from here its files are read and saved, and anything else is done in a terminal there",
      );
    return root;
  });

/** The same place on the worker, when the root is a checkout that is on one of another machine. */
export const awayPlace = (root: ResolvedRoot, relative: string): RemotePlace | undefined =>
  root.ref._tag === "checkout" ? remotePlaceOf(join(root.directory, relative, ".")) : undefined;

export const gitError = (error: {
  readonly _tag: string;
  readonly message: string;
  readonly directory?: unknown;
}): BadRequestError =>
  badRequest(
    error._tag === "NotARepository" ? `${String(error.directory)} is not a repository` : error.message,
  );
export type FolderSurvey = {
  /** Every file below the folder, relative to it; a link is a file, not followed. */
  readonly files: readonly string[];
  /** Which of `files` are links. */
  readonly links: readonly string[];
  /** The first folder found to hold a `.git`: a repository of its own. The walk stops there. */
  readonly repository: string | undefined;
};

export const surveyFolder = async (folder: string): Promise<FolderSurvey> => {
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
