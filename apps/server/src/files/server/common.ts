/**
 * What the file API's operations share: the capabilities they need, the refusal of a read-only
 * root, git's errors in the API's words, and the survey of a folder a move or a delete takes.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { BadRequestError } from "@corvi/contracts/errors";
import type { FileRootRef } from "@corvi/contracts/files";
import { Bus, Changes } from "../../integrations/api/capabilities.ts";
import { badRequest, type FileError } from "./confine.ts";
import { resolveRoot, type ResolvedRoot } from "./roots.ts";

export type Needs = Changes;

/** A root a request may change: refused, before anything is looked at, when it is read-only. */
export const writable = (ref: FileRootRef): Effect.Effect<ResolvedRoot, FileError, Needs> =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(ref);
    if (root.readOnly) return yield* badRequest(root.readOnly);
    return root;
  });

/** Tell the pages that files of a root changed; a project's own page listens for its projects too. */
export const announceFiles = (ref: FileRootRef): Effect.Effect<void, never, Bus> =>
  Effect.gen(function* () {
    const bus = yield* Bus;
    yield* bus.announce("changes");
    if (ref._tag === "project") yield* bus.announce("projects");
  });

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
