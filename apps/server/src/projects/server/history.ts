/**
 * The history of a project's files: Corvi commits them to the project's own repository, so there is a
 * way back from anything an agent or a person writes there while nobody looks.
 *
 * A loop looks at every project once a minute, which also finds what was edited outside Corvi. It never
 * pushes, and the user's own git configuration cannot stop it (`Repositories.commitEverything`).
 */
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Schedule } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import type { ProjectDto, ProjectHistoryDto } from "@corvi/contracts/projects";
import { Repositories, type ChangedPath, type CommitEverythingOutcome } from "@corvi/repositories";

import { announce } from "../../capabilities/bus.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import { repositoriesOverShell } from "../../change/repositories-layer.ts";
import { workspaces } from "../../workspace/server/index.ts";
import { listProjects } from "./store.ts";

/** How long the files must be left alone before they are committed. */
export const QUIET_MS = 60_000;
/** The longest a difference waits when they never are. */
export const LONGEST_MS = 10 * 60_000;
/** A new file over this is not committed: a history keeps it for good. */
export const MAX_NEW_FILE_BYTES = 50 * 1024 * 1024;

const AUTHOR = { name: "Corvi", email: "corvi@localhost" };

/** What was seen of a project's uncommitted files: how they looked, since when they look like that,
 * and since when there are any. */
export type Pending = {
  readonly looks: string;
  readonly since: number;
  readonly first: number;
};

/** What is pending after a look at `now`; absent when nothing differs from the last commit. */
export const pendingAfter = (
  before: Pending | undefined,
  looks: string,
  now: number,
): Pending | undefined => {
  if (looks === "") return undefined;
  if (before === undefined) return { looks, since: now, first: now };
  return before.looks === looks ? before : { looks, since: now, first: before.first };
};

/** Whether what is pending is committed at `now`. */
export const isDue = (pending: Pending, now: number): boolean =>
  now - pending.since >= QUIET_MS || now - pending.first >= LONGEST_MS;

/** By folder: what is pending, and why the last commit was not made. */
const pending = new Map<string, Pending>();
const problems = new Map<string, string>();

/** The uncommitted files as one text that differs whenever one of them does. Size and time, not
 * content: this runs every minute. */
const looksOf = async (folder: string, files: readonly ChangedPath[]): Promise<string> => {
  const lines = await Promise.all(
    files.map(async ({ path, change, bytes }) => {
      const time = await lstat(join(folder, path)).then(
        (stat) => stat.mtimeMs,
        () => 0,
      );
      return `${change} ${bytes} ${time} ${path}`;
    }),
  );
  return lines.join("\n");
};

const MESSAGE_FILES = 20;

/** The commit's message: the file, or how many and which. */
export const messageFor = (files: readonly Pick<ChangedPath, "path">[]): string => {
  const [only] = files;
  if (files.length === 1 && only !== undefined) return `Update ${only.path}`;
  const named = files.slice(0, MESSAGE_FILES).map((file) => file.path);
  const more = files.length - named.length;
  return [`Update ${files.length} files`, "", ...named, ...(more > 0 ? [`and ${more} more`] : [])].join("\n");
};

const megabytes = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))} MB`;

/** Why an outcome left the files uncommitted; absent when it did not. */
export const problemOf = (outcome: CommitEverythingOutcome): string | undefined => {
  if (outcome._tag === "InProgress")
    return `git is in the middle of ${outcome.what} here: Corvi commits again once that is finished`;
  if (outcome._tag === "TooLarge")
    return `${outcome.files
      .map((file) => `${file.path} (${megabytes(file.bytes)})`)
      .join(", ")} is too large to keep in the history: move it away or add it to .gitignore`;
  return undefined;
};

const setProblem = (folder: string, problem: string | undefined): void => {
  if (problem === undefined) problems.delete(folder);
  else problems.set(folder, problem);
};

/** Make the folder a repository when it is none, so git never answers for one around it. Answers whether
 * it is one. */
export const ensureRepository = (folder: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    yield* (yield* Repositories).initializeRepository(AbsolutePath.make(folder));
    return true;
  }).pipe(
    Effect.catch(() => Effect.succeed(false)),
    Effect.provide(repositoriesOverShell),
  );

/** Commit everything in the folder now, and remember why when that is not possible. */
export const commitProject = (folder: string, message: string): Effect.Effect<void, never, Repositories> =>
  Effect.gen(function* () {
    const repositories = yield* Repositories;
    const directory = AbsolutePath.make(folder);
    // Again when it is gone, so a folder never commits into a repository around it.
    yield* repositories.initializeRepository(directory);
    const outcome = yield* repositories.commitEverything({
      directory,
      message,
      author: AUTHOR,
      maxNewFileBytes: MAX_NEW_FILE_BYTES,
    });
    const problem = problemOf(outcome);
    setProblem(folder, problem);
    if (problem === undefined) pending.delete(folder);
  }).pipe(Effect.catch((error) => Effect.sync(() => setProblem(folder, messageOf(error)))));

/** One look at one project's files. Answers whether there is something new to show. */
export const lookAtProject = (folder: string, now: number): Effect.Effect<boolean, never, Repositories> =>
  Effect.gen(function* () {
    const repositories = yield* Repositories;
    const directory = AbsolutePath.make(folder);
    const problemBefore = problems.get(folder);
    yield* repositories.initializeRepository(directory);
    const files = yield* repositories.uncommittedPaths(directory);
    const before = pending.get(folder);
    const after = pendingAfter(before, yield* Effect.promise(() => looksOf(folder, files)), now);
    if (after === undefined) {
      pending.delete(folder);
      problems.delete(folder);
      return before !== undefined || problemBefore !== undefined;
    }
    pending.set(folder, after);
    if (isDue(after, now)) yield* commitProject(folder, messageFor(files));
    return after !== before || !pending.has(folder) || problems.get(folder) !== problemBefore;
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        const problem = messageOf(error);
        const known = problems.get(folder) === problem;
        setProblem(folder, problem);
        return !known;
      }),
    ),
  );

/** How the files stand, read now. */
export const projectHistory = (project: ProjectDto): Effect.Effect<ProjectHistoryDto> =>
  Effect.gen(function* () {
    const repositories = yield* Repositories;
    const directory = AbsolutePath.make(project.path);
    yield* repositories.initializeRepository(directory);
    const latest = yield* repositories.latestCommit(directory);
    const uncommitted = (yield* repositories.uncommittedPaths(directory)).length;
    const problem = uncommitted === 0 ? undefined : problems.get(project.path);
    return {
      ...(latest === undefined ? {} : { latest }),
      uncommitted,
      ...(problem === undefined ? {} : { problem }),
    };
  }).pipe(
    Effect.catch((error) => Effect.succeed({ uncommitted: 0, problem: messageOf(error) })),
    Effect.provide(repositoriesOverShell),
  );

/** One look at every project this server hosts. */
const lookAtAll = Effect.gen(function* () {
  let news = false;
  for (const workspace of workspaces()) {
    if (workspace.remote !== undefined) continue;
    const projects = yield* listProjects(workspace.id).pipe(Effect.orElseSucceed(() => []));
    for (const project of projects) news = (yield* lookAtProject(project.path, Date.now())) || news;
  }
  if (news) announce("projects");
});

/** The loop, for as long as the server runs. */
export const projectHistoryLoop: Effect.Effect<void> = lookAtAll.pipe(
  Effect.catchCause((cause) =>
    Effect.sync(() => console.error("could not look at the projects' files:", cause)),
  ),
  Effect.repeat(Schedule.spaced("1 minute")),
  Effect.asVoid,
  Effect.provide(repositoriesOverShell),
);
