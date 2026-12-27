/**
 * The schedules of a project: the `*.schedule.md` files directly in its folder. Folders in it are not
 * looked into, since one can be a clone with files of its own.
 *
 * A file that does not read as a schedule is listed with why, and does not run. An edit changes the
 * fields it names and leaves the rest of the file as written.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Result, Semaphore } from "effect";

import { slugFor } from "@corvi/changes/record";
import { BadRequestError, ConflictError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import type { ProjectDto } from "@corvi/contracts/projects";
import {
  SCHEDULE_EXTENSION,
  type ScheduleCreateDto,
  type ScheduleDto,
  type ScheduleUpdateDto,
} from "@corvi/contracts/schedules";
import { writeBody, writeField } from "@corvi/markdown/fields";

import { messageOf } from "../../capabilities/effect/support.ts";
import { isPathSegment, textRevision, writeAtomic } from "../../capabilities/files.ts";
import { workspaces } from "../../workspace/server/index.ts";
import { projectAgents, type ProjectAgents } from "./agents.ts";
import { lookAt, type Look } from "./due.ts";
import { nextTimes, parseSchedule, parseTiming, type Schedule } from "./file.ts";
import { forgetSchedule, readState, updateState, type ScheduleRef } from "./state.ts";

/** One file as it was read: a schedule that can run, or why it cannot. */
export type ScheduleFile = {
  readonly id: string;
  readonly file: string;
  readonly revision: string;
  readonly read: Result.Result<Schedule, readonly string[]>;
};

const codeOf = (cause: unknown): unknown =>
  typeof cause === "object" && cause !== null ? (cause as { code?: unknown }).code : undefined;

const internal =
  (what: string) =>
  (cause: unknown): InternalError =>
    new InternalError({ message: `${what}: ${messageOf(cause)}` });

const noSchedule = (id: string): NotFoundError => new NotFoundError({ message: `no schedule ${id}` });

export const refOf = (project: ProjectDto, schedule: string): ScheduleRef => ({
  workspace: project.workspace,
  project: project.id,
  schedule,
});

const fileFrom = (id: string, text: string): ScheduleFile => ({
  id,
  file: `${id}${SCHEDULE_EXTENSION}`,
  revision: textRevision(text),
  read: parseSchedule(text),
});

const pathOf = (project: ProjectDto, id: string): Effect.Effect<string, NotFoundError> =>
  isPathSegment(id) && !id.startsWith(".")
    ? Effect.succeed(join(project.path, `${id}${SCHEDULE_EXTENSION}`))
    : Effect.fail(noSchedule(id));

const readText = (path: string, id: string): Effect.Effect<string, NotFoundError | InternalError> =>
  Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: (cause) =>
      codeOf(cause) === "ENOENT" ? noSchedule(id) : internal(`could not read ${path}`)(cause),
  });

/** Every schedule file of the project, by name. */
export const scheduleFiles = (project: ProjectDto): Effect.Effect<readonly ScheduleFile[], InternalError> =>
  Effect.gen(function* () {
    const names = yield* Effect.tryPromise({
      try: () => readdir(project.path),
      catch: internal(`could not list ${project.path}`),
    });
    const ids = names
      .filter((name) => name.endsWith(SCHEDULE_EXTENSION) && !name.startsWith("."))
      .map((name) => name.slice(0, -SCHEDULE_EXTENSION.length))
      .sort((a, b) => a.localeCompare(b));
    return yield* Effect.forEach(
      ids,
      (id) =>
        readText(join(project.path, `${id}${SCHEDULE_EXTENSION}`), id).pipe(
          Effect.map((text) => fileFrom(id, text)),
          // Listed all the same, so somebody sees it.
          Effect.catch((error) =>
            Effect.succeed({ ...fileFrom(id, ""), read: Result.fail([error.message]) }),
          ),
        ),
      { concurrency: 8 },
    );
  });

export const readScheduleFile = (
  project: ProjectDto,
  id: string,
): Effect.Effect<ScheduleFile, NotFoundError | InternalError> =>
  Effect.gen(function* () {
    return fileFrom(id, yield* readText(yield* pathOf(project, id), id));
  });

/** Look at a schedule at `now`. One that is new, retimed, or turned on or off counts from here, which is
 * remembered at once. */
export const lookAtSchedule = (
  project: ProjectDto,
  id: string,
  schedule: Schedule,
  now: Date,
): Effect.Effect<Look, InternalError> =>
  Effect.gen(function* () {
    const ref = refOf(project, id);
    const look = lookAt(schedule, schedule.enabled && !project.archived, yield* readState(ref), now);
    if (look._tag === "CountFrom")
      yield* updateState(ref, (state) => ({ ...(state ?? { runs: [] }), ...look.counting }));
    return look;
  });

/** After a write: its times count from then, not from the loop's next look, which could be after the
 * first of them. The loop does it again when this fails. */
const settle = (project: ProjectDto, { id, read }: ScheduleFile): Effect.Effect<void> =>
  Result.isFailure(read)
    ? Effect.void
    : lookAtSchedule(project, id, read.success, new Date()).pipe(Effect.ignore);

/** What holds a run back that is due, as the loop finds it (`loop.ts`). Nothing does when neither can be
 * asked. */
const heldBy = (
  project: ProjectDto,
  { waitForSlot, agent }: Schedule,
  agents: ProjectAgents,
): Effect.Effect<ScheduleDto["waiting"]> =>
  Effect.gen(function* () {
    const workspace = workspaces().find((one) => one.id === project.workspace);
    if (waitForSlot === true && workspace !== undefined && !(yield* agents.slotFree(workspace, project)))
      return "slot" as const;
    if (agent === "standing" && !(yield* agents.standingFree(project))) return "agent" as const;
    return undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));

/** A file with what is remembered of it, as the page shows it. */
const describe = (
  project: ProjectDto,
  { id, file, revision, read }: ScheduleFile,
  agents: ProjectAgents = projectAgents,
): Effect.Effect<ScheduleDto> =>
  Effect.gen(function* () {
    const state = yield* Effect.result(readState(refOf(project, id)));
    const runs = Result.isSuccess(state) ? (state.success?.runs ?? []) : [];
    if (Result.isFailure(read))
      return {
        id,
        file,
        revision,
        title: id,
        cron: "",
        enabled: true,
        text: "",
        problem: read.failure.join("; "),
        runs,
      };
    const schedule = read.success;
    const problem = Result.isFailure(state) ? state.failure.message : undefined;
    const timing = parseTiming(schedule.cron, schedule.timezone);
    const active = schedule.enabled && !project.archived && problem === undefined;
    const now = new Date();
    const [next] = active && Result.isSuccess(timing) ? nextTimes(timing.success, now, 1) : [];
    const due =
      active && Result.isSuccess(state) && lookAt(schedule, active, state.success, now)._tag === "Due";
    const waiting = due ? yield* heldBy(project, schedule, agents) : undefined;
    return {
      id,
      file,
      revision,
      ...schedule,
      ...(problem === undefined ? {} : { problem }),
      ...(next === undefined ? {} : { next: next.toISOString() }),
      ...(waiting === undefined ? {} : { waiting }),
      runs,
    };
  });

export const listSchedules = (
  project: ProjectDto,
  agents?: ProjectAgents,
): Effect.Effect<readonly ScheduleDto[], InternalError> =>
  Effect.flatMap(scheduleFiles(project), (files) =>
    Effect.forEach(files, (file) => describe(project, file, agents)),
  );

export const readSchedule = (
  project: ProjectDto,
  id: string,
): Effect.Effect<ScheduleDto, NotFoundError | InternalError> =>
  Effect.flatMap(readScheduleFile(project, id), (file) => describe(project, file));

type FieldEdit = Partial<Omit<ScheduleUpdateDto, "revision">>;

/** The text with the fields set, each as `writeField` does it; undefined when its frontmatter does not
 * read. Null and an empty text take a field out, and so does what absent says already: `enabled: true`,
 * `waitForSlot: false`, `agent: new`. */
const withEdits = (text: string, edit: FieldEdit): string | undefined => {
  const { text: body, enabled, waitForSlot, agent, ...named } = edit;
  const fields: readonly (readonly [string, unknown])[] = [
    ...Object.entries(named).filter(([, value]) => value !== undefined),
    ...(waitForSlot === undefined ? [] : [["waitForSlot", waitForSlot ? true : null] as const]),
    ...(agent === undefined ? [] : [["agent", agent === "new" ? null : agent] as const]),
    ...(enabled === undefined ? [] : [["enabled", enabled ? null : false] as const]),
  ];
  const written = fields.reduce<string | undefined>((now, [name, value]) => {
    const kept = typeof value === "string" ? value.trim() : value;
    return now === undefined
      ? undefined
      : writeField(now, name, kept === null || kept === "" ? undefined : kept);
  }, text);
  return written === undefined || body === undefined ? written : writeBody(written, body);
};

/** What would be written, or why it is no schedule. */
const checked = (id: string, text: string): Effect.Effect<ScheduleFile, BadRequestError> => {
  const file = fileFrom(id, text);
  return Result.isFailure(file.read)
    ? Effect.fail(new BadRequestError({ message: file.read.failure.join("; ") }))
    : Effect.succeed(file);
};

/** Make a schedule's file, named after its title. */
export const createSchedule = (
  project: ProjectDto,
  draft: ScheduleCreateDto,
): Effect.Effect<ScheduleDto, BadRequestError | ConflictError | NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const id = slugFor(draft.title);
    if (id === "")
      return yield* new BadRequestError({
        message: "the title needs a letter or a digit: it names the file",
      });
    const text = withEdits("", draft) ?? "";
    const file = yield* checked(id, text);
    const path = yield* pathOf(project, id);
    yield* Effect.tryPromise({
      try: () => writeFile(path, text, { flag: "wx" }),
      catch: (cause) =>
        codeOf(cause) === "EEXIST"
          ? new ConflictError({ message: `there is already a file ${file.file}: choose another title` })
          : internal(`could not write ${path}`)(cause),
    });
    yield* forgetSchedule(refOf(project, id));
    yield* settle(project, file);
    return yield* describe(project, file);
  });

/** One edit at a time: it reads the file and writes it back. */
const lock = Semaphore.makeUnsafe(1);

/** Edit a schedule's file. Refused when it is no longer the version the edit was made against, and when
 * the result would be no schedule. */
export const updateSchedule = (
  project: ProjectDto,
  id: string,
  { revision, ...edit }: ScheduleUpdateDto,
): Effect.Effect<ScheduleDto, BadRequestError | ConflictError | NotFoundError | InternalError> =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const path = yield* pathOf(project, id);
      const text = yield* readText(path, id);
      if (textRevision(text) !== revision)
        return yield* new ConflictError({
          message: `${id}${SCHEDULE_EXTENSION} changed since you opened it: read it again, then make the edit`,
        });
      const written = withEdits(text, edit);
      if (written === undefined)
        return yield* new BadRequestError({
          message: `the frontmatter of ${id}${SCHEDULE_EXTENSION} does not read as YAML: correct the file first`,
        });
      const file = yield* checked(id, written);
      yield* Effect.tryPromise({
        try: () => writeAtomic(path, written),
        catch: internal(`could not write ${path}`),
      });
      yield* settle(project, file);
      return yield* describe(project, file);
    }),
  );
