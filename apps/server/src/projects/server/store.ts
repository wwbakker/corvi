/**
 * Projects on disk: one folder each, whose `PROJECT.md` is the whole record.
 *
 *     <projects root>/<workspace>/<project>/PROJECT.md
 *
 * A folder with that file is a project, whoever made it. One whose file does not read as a record is
 * listed with the problem, not hidden: its files are somebody's. An edit changes the fields it names in
 * the file's text and leaves the rest as written, one edit at a time in this process.
 */
import { mkdir, readdir, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Effect, Schema, Semaphore } from "effect";

import { slugFor } from "@corvi/changes/record";
import { projectsRoot } from "@corvi/configuration/node";
import { BadRequestError, ConflictError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import {
  PROJECT_FILE,
  type ProjectCreateDto,
  type ProjectDto,
  type ProjectUpdateDto,
} from "@corvi/contracts/projects";
import { writeField } from "@corvi/markdown/fields";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";

import { messageOf } from "../../capabilities/effect/support.ts";
import { isPathSegment, textRevision, writeAtomic } from "../../capabilities/files.ts";
import { expandTilde } from "../../workspace/server/index.ts";

/** What the frontmatter says. Keys Corvi does not know are the user's own, and are left alone. */
const RecordSchema = Schema.Struct({
  title: Schema.String,
  repositories: Schema.optional(Schema.Array(Schema.String)),
  archived: Schema.optional(Schema.Boolean),
});
const decodeRecord = Schema.decodeUnknownResult(RecordSchema);

const codeOf = (cause: unknown): unknown =>
  typeof cause === "object" && cause !== null ? (cause as { code?: unknown }).code : undefined;

const internal =
  (what: string) =>
  (cause: unknown): InternalError =>
    new InternalError({ message: `${what}: ${messageOf(cause)}` });

const noProject = (id: string): NotFoundError => new NotFoundError({ message: `no project ${id}` });

/** The folder a workspace's projects are in. */
export const projectsDirectory = (workspace: string): string => join(projectsRoot(), workspace);

/** A project's folder, or a 404 for an id that is not a folder name. Both are put in a path. */
export const projectFolder = (workspace: string, id: string): Effect.Effect<string, NotFoundError> =>
  isPathSegment(workspace) && isPathSegment(id) && !id.startsWith(".")
    ? Effect.succeed(join(projectsDirectory(workspace), id))
    : Effect.fail(noProject(id));

/** Paths as a record keeps them: trimmed, `~` written out, each once, no empties. */
const cleanRepositories = (paths: readonly string[]): string[] => [
  ...new Set(
    paths
      .map((path) => path.trim())
      .filter((path) => path !== "")
      .map((path) => expandTilde(path)),
  ),
];

const relative = (paths: readonly string[]): string | undefined => paths.find((path) => !isAbsolute(path));

/** The project a `PROJECT.md` describes. */
export const projectFrom = (workspace: string, id: string, folder: string, text: string): ProjectDto => {
  const unread = (problem: string): ProjectDto => ({
    id,
    workspace,
    path: folder,
    title: id,
    repositories: [],
    archived: false,
    revision: textRevision(text),
    problem,
  });
  const parts = splitFrontmatter(text);
  if (parts === undefined)
    return unread(`${PROJECT_FILE} has no frontmatter that reads as YAML: it starts with a --- block`);
  const decoded = decodeRecord(parts.fields);
  if (decoded._tag === "Failure") return unread(`${PROJECT_FILE}: ${decoded.failure.message}`);
  const { title, repositories = [], archived = false } = decoded.success;
  const cleaned = cleanRepositories(repositories);
  const wrong = relative(cleaned);
  return {
    id,
    workspace,
    path: folder,
    title: title.trim() || id,
    repositories: cleaned,
    archived,
    revision: textRevision(text),
    ...(wrong === undefined ? {} : { problem: `${PROJECT_FILE}: ${wrong} is not an absolute path` }),
  };
};

/** The file's text; absent when there is none, and so no project. */
const readRecord = (folder: string): Effect.Effect<string | undefined, InternalError> =>
  Effect.tryPromise({
    try: () =>
      readFile(join(folder, PROJECT_FILE), "utf8").catch((cause: unknown) => {
        const code = codeOf(cause);
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        throw cause;
      }),
    catch: internal(`could not read ${join(folder, PROJECT_FILE)}`),
  });

/** Every project of the workspace by title, archived ones included. */
export const listProjects = (workspace: string): Effect.Effect<readonly ProjectDto[], InternalError> =>
  Effect.gen(function* () {
    if (!isPathSegment(workspace)) return [];
    const directory = projectsDirectory(workspace);
    const names = yield* Effect.tryPromise({
      try: () =>
        readdir(directory).catch((cause: unknown) => {
          if (codeOf(cause) === "ENOENT") return [];
          throw cause;
        }),
      catch: internal("could not list the projects"),
    });
    const found = yield* Effect.forEach(
      names.filter((name) => !name.startsWith(".")),
      (id) => {
        const folder = join(directory, id);
        return readRecord(folder).pipe(
          Effect.map((text) => (text === undefined ? undefined : projectFrom(workspace, id, folder, text))),
          // One that cannot be read is still listed, so somebody sees it.
          Effect.catch((error) =>
            Effect.succeed({ ...projectFrom(workspace, id, folder, ""), problem: error.message }),
          ),
        );
      },
      { concurrency: 8 },
    );
    return found
      .filter((project) => project !== undefined)
      .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  });

/** One project, or a 404. */
export const readProject = (
  workspace: string,
  id: string,
): Effect.Effect<ProjectDto, NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const folder = yield* projectFolder(workspace, id);
    const text = yield* readRecord(folder);
    if (text === undefined) return yield* noProject(id);
    return projectFrom(workspace, id, folder, text);
  });

/** One writer at a time: an edit reads the file and writes it back. */
const lock = Semaphore.makeUnsafe(1);

const checkedTitle = (raw: string): Effect.Effect<string, BadRequestError> => {
  const title = raw.trim();
  return title === ""
    ? Effect.fail(new BadRequestError({ message: "a project needs a title" }))
    : Effect.succeed(title);
};

const checkedRepositories = (paths: readonly string[]): Effect.Effect<string[], BadRequestError> => {
  const cleaned = cleanRepositories(paths);
  const wrong = relative(cleaned);
  return wrong === undefined
    ? Effect.succeed(cleaned)
    : Effect.fail(new BadRequestError({ message: `a repository is an absolute path, not ${wrong}` }));
};

const save = (folder: string, text: string): Effect.Effect<void, InternalError> =>
  Effect.tryPromise({
    try: () => writeAtomic(join(folder, PROJECT_FILE), text),
    catch: internal(`could not write ${join(folder, PROJECT_FILE)}`),
  });

/** The text with `fields` set, each as `writeField` does it. */
const withFields = (
  text: string,
  fields: readonly (readonly [name: string, value: unknown])[],
): string | undefined =>
  fields.reduce<string | undefined>(
    (written, [name, value]) => (written === undefined ? undefined : writeField(written, name, value)),
    text,
  );

/** Make a project's folder and its `PROJECT.md`. The id is the title's slug; a folder of that name,
 * an archived project's too, is a conflict. */
export const createProject = (
  workspace: string,
  draft: ProjectCreateDto,
): Effect.Effect<ProjectDto, BadRequestError | ConflictError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const title = yield* checkedTitle(draft.title);
    const repositories = yield* checkedRepositories(draft.repositories ?? []);
    const id = slugFor(title);
    if (id === "")
      return yield* new BadRequestError({
        message: "the title needs a letter or a digit: it names the folder",
      });
    const folder = yield* projectFolder(workspace, id);
    const record = withFields("", [
      ["title", title],
      ["repositories", repositories],
    ]);
    const about = draft.about?.trim();
    const text = `${record ?? ""}${about ? `\n${about}\n` : ""}`;
    yield* Effect.tryPromise({
      try: async () => {
        await mkdir(projectsDirectory(workspace), { recursive: true });
        await mkdir(folder);
      },
      catch: (cause) =>
        codeOf(cause) === "EEXIST"
          ? new ConflictError({ message: `there is already a folder ${folder}: choose another title` })
          : internal(`could not make ${folder}`)(cause),
    });
    yield* save(folder, text);
    return projectFrom(workspace, id, folder, text);
  });

/** Edit the record. Refused when the file is no longer the version the edit was made against, and when
 * its frontmatter does not read: there is no field to change without guessing at the rest. */
export const updateProject = (
  workspace: string,
  id: string,
  edit: ProjectUpdateDto,
): Effect.Effect<ProjectDto, BadRequestError | ConflictError | NotFoundError | InternalError> =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const folder = yield* projectFolder(workspace, id);
      const fields: (readonly [string, unknown])[] = [];
      if (edit.title !== undefined) fields.push(["title", yield* checkedTitle(edit.title)]);
      if (edit.repositories !== undefined)
        fields.push(["repositories", yield* checkedRepositories(edit.repositories)]);
      // Absent is what a project that is not archived says.
      if (edit.archived !== undefined) fields.push(["archived", edit.archived ? true : undefined]);
      const text = yield* readRecord(folder);
      if (text === undefined) return yield* noProject(id);
      if (textRevision(text) !== edit.revision)
        return yield* new ConflictError({
          message: `${PROJECT_FILE} changed since you opened it: read it again, then make the edit`,
        });
      const { problem } = projectFrom(workspace, id, folder, text);
      const written = splitFrontmatter(text) === undefined ? undefined : withFields(text, fields);
      if (written === undefined)
        return yield* new BadRequestError({
          message: `${problem ?? `${PROJECT_FILE} does not read as YAML`}. Correct the file first.`,
        });
      if (written !== text) yield* save(folder, written);
      return projectFrom(workspace, id, folder, written);
    }),
  );

/** One project, for something new in it: an archived one is put away, and refuses. */
export const readOpenProject = (
  workspace: string,
  id: string,
): Effect.Effect<ProjectDto, BadRequestError | NotFoundError | InternalError> =>
  Effect.filterOrFail(
    readProject(workspace, id),
    (project) => !project.archived,
    (project) =>
      new BadRequestError({
        message: `the project ${project.title} is archived: take it out of the archive first`,
      }),
  );
