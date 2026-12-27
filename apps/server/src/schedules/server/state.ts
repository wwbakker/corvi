/**
 * What Corvi remembers of a schedule: from when its times count, and how its runs went: the agent each
 * went to and the changes that made. One JSON file per schedule, beside the workspace's other data and not
 * in the project's folder, whose history would get a commit for every run.
 *
 * Two servers can share these files (the app, and one that is being developed). A run that is due is
 * therefore claimed first, by making a file only one of them can make.
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Schema, Semaphore } from "effect";

import { workspacesDataDir } from "@corvi/configuration/node";
import { InternalError } from "@corvi/contracts/errors";
import type { ProjectRef } from "@corvi/contracts/projects";
import { ScheduleRunSchema, type ScheduleRunDto } from "@corvi/contracts/schedules";

import { messageOf } from "../../capabilities/effect/support.ts";
import { writeAtomic } from "../../capabilities/files.ts";

const StateSchema = Schema.Struct({
  timing: Schema.String,
  since: Schema.String,
  /** Newest first. */
  runs: Schema.Array(ScheduleRunSchema),
});
export type ScheduleState = typeof StateSchema.Type;
const decodeState = Schema.decodeUnknownSync(StateSchema);

/** A schedule, by its project and its id. The ids are folder and file names. */
export type ScheduleRef = ProjectRef & { readonly schedule: string };

const RUNS_KEPT = 20;
const STATE_SUFFIX = ".json";
const CLAIM_INFIX = ".claim-";

const directoryOf = ({ workspace, project }: ProjectRef): string =>
  join(workspacesDataDir(), workspace, "schedules", project);
const pathOf = (ref: ScheduleRef): string => join(directoryOf(ref), `${ref.schedule}${STATE_SUFFIX}`);

const codeOf = (cause: unknown): unknown =>
  typeof cause === "object" && cause !== null ? (cause as { code?: unknown }).code : undefined;

const internal =
  (what: string) =>
  (cause: unknown): InternalError =>
    new InternalError({ message: `${what}: ${messageOf(cause)}` });

/** What is remembered; undefined for a schedule not seen before. A file that does not read is a failure,
 * not a new schedule: its times would count again. */
export const readState = (ref: ScheduleRef): Effect.Effect<ScheduleState | undefined, InternalError> =>
  Effect.tryPromise({
    try: async () => {
      const text = await readFile(pathOf(ref), "utf8").catch((cause: unknown) => {
        if (codeOf(cause) === "ENOENT") return undefined;
        throw cause;
      });
      return text === undefined ? undefined : decodeState(JSON.parse(text));
    },
    catch: internal(`could not read what is remembered of the schedule, ${pathOf(ref)}`),
  });

/** One writer at a time in this process: a write is made from what was read. */
const lock = Semaphore.makeUnsafe(1);

/** Change what is remembered, from what is there now. */
export const updateState = (
  ref: ScheduleRef,
  change: (state: ScheduleState | undefined) => ScheduleState,
): Effect.Effect<void, InternalError> =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const next = change(yield* readState(ref));
      yield* Effect.tryPromise({
        try: async () => {
          await mkdir(directoryOf(ref), { recursive: true });
          await writeAtomic(pathOf(ref), `${JSON.stringify(next, null, 2)}\n`);
        },
        catch: internal(`could not write ${pathOf(ref)}`),
      });
    }),
  );

/** The last run that started an agent: until it is finished, no other run starts. */
export const lastStarted = (state: ScheduleState | undefined): ScheduleRunDto | undefined =>
  state?.runs.find((run) => run.window !== undefined);

/** The state with `run` added. One that has none yet counts from now, for no timing: the next look
 * gives it one. The last run that started an agent is kept however many were skipped since. */
export const withRun = (state: ScheduleState | undefined, run: ScheduleRunDto): ScheduleState => {
  const runs = [run, ...(state?.runs ?? [])];
  const started = lastStarted({ timing: "", since: "", runs });
  const kept = runs.slice(0, RUNS_KEPT);
  return {
    ...(state ?? { timing: "", since: new Date().toISOString() }),
    runs: started === undefined || kept.includes(started) ? kept : [...kept.slice(0, -1), started],
  };
};

type RunOfWindow = { readonly ref: ScheduleRef; readonly run: ScheduleRunDto };

/** The runs whose agent is in `window` and still has their text, the last first. */
const openRunsIn = (project: ProjectRef, window: string): Effect.Effect<readonly RunOfWindow[]> =>
  Effect.gen(function* () {
    const names = yield* Effect.promise(() => readdir(directoryOf(project)).catch(() => []));
    const found: RunOfWindow[] = [];
    for (const name of names) {
      if (!name.endsWith(STATE_SUFFIX)) continue;
      const ref = { ...project, schedule: name.slice(0, -STATE_SUFFIX.length) };
      const state = yield* readState(ref).pipe(Effect.orElseSucceed(() => undefined));
      for (const run of state?.runs ?? [])
        if (run.window === window && run.endedAt === undefined) found.push({ ref, run });
    }
    return found.sort((a, b) => startOf(b.run).localeCompare(startOf(a.run)));
  });

/** Change one run of what is remembered now. */
const editRun = (
  { ref, run: edited }: RunOfWindow,
  edit: (run: ScheduleRunDto) => ScheduleRunDto,
): Effect.Effect<void, InternalError> =>
  updateState(ref, (now) => ({
    ...(now ?? { timing: "", since: edited.at }),
    runs: (now?.runs ?? []).map((run) =>
      run.window === edited.window && startOf(run) === startOf(edited) ? edit(run) : run,
    ),
  }));

/** Remember that the agent in the window `window` made `change`, if it did so for a schedule of the project.
 * The standing agent has had many runs, of any schedule: the change is of the last, and of none once that
 * ended. Answers whether there was one. */
export const noteChange = (
  project: ProjectRef,
  window: string,
  change: string,
): Effect.Effect<boolean, InternalError> =>
  Effect.gen(function* () {
    const [last] = yield* openRunsIn(project, window);
    if (last === undefined) return false;
    yield* editRun(last, (run) => ({ ...run, changes: [...(run.changes ?? []), change] }));
    return true;
  });

/** The standing agent in `window` ended its turn: what it does from now on is for somebody else. An agent
 * that a run started has no other work, so its run stays open. Answers whether there was one to end. */
export const endStandingRuns = (project: ProjectRef, window: string): Effect.Effect<boolean, InternalError> =>
  Effect.gen(function* () {
    const endedAt = new Date().toISOString();
    const standing = (yield* openRunsIn(project, window)).filter(({ run }) => run.standing === true);
    for (const open of standing) yield* editRun(open, (run) => ({ ...run, endedAt }));
    return standing.length > 0;
  });

const startOf = (run: ScheduleRunDto): string => run.startedAt ?? run.at;

const claimOf = ({ schedule }: ScheduleRef, at: Date): string => `${schedule}${CLAIM_INFIX}${at.getTime()}`;

/** Take the run that is due at `at`: for one caller only, whichever server asks, which gets the time the
 * schedule counted from. It is marked as done before it is: a server that stops halfway loses the run, and
 * never makes it twice. */
export const claimRun = (ref: ScheduleRef, at: Date): Effect.Effect<string | undefined, InternalError> =>
  Effect.gen(function* () {
    const directory = directoryOf(ref);
    const prefix = `${ref.schedule}${CLAIM_INFIX}`;
    const claim = claimOf(ref, at);
    const mine = yield* Effect.tryPromise({
      try: async () => {
        await mkdir(directory, { recursive: true });
        return await writeFile(join(directory, claim), "", { flag: "wx" }).then(
          () => true,
          (cause: unknown) => {
            if (codeOf(cause) === "EEXIST") return false;
            throw cause;
          },
        );
      },
      catch: internal(`could not claim the run of ${ref.schedule}`),
    });
    if (!mine) return undefined;
    // Since the caller read the state, another server may have run it and removed its claim, or the user may
    // have retimed it or turned it off.
    let since: string | undefined;
    yield* updateState(ref, (now) => {
      const state = now ?? { timing: "", since: new Date(0).toISOString(), runs: [] };
      if (Date.parse(state.since) >= at.getTime()) return state;
      since = state.since;
      return { ...state, since: at.toISOString() };
    });
    if (since === undefined) return undefined;
    // The claims of earlier runs: the state is past them.
    yield* Effect.tryPromise(async () => {
      for (const name of await readdir(directory))
        if (name.startsWith(prefix) && name !== claim) await rm(join(directory, name), { force: true });
    }).pipe(Effect.ignore);
    return since;
  });

/** Give back a run that was claimed and did not happen: it is due again, unless the schedule was changed
 * meanwhile. */
export const releaseRun = (ref: ScheduleRef, at: Date, since: string): Effect.Effect<void, InternalError> =>
  Effect.gen(function* () {
    yield* updateState(ref, (now) => {
      const state = now ?? { timing: "", since, runs: [] };
      return state.since === at.toISOString() ? { ...state, since } : state;
    });
    yield* Effect.promise(() => rm(join(directoryOf(ref), claimOf(ref, at)), { force: true }));
  });

/** Forget one schedule, by the names in its project's folder of states. */
const forget = async (directory: string, names: readonly string[], schedule: string): Promise<void> => {
  for (const name of names)
    if (name === `${schedule}${STATE_SUFFIX}` || name.startsWith(`${schedule}${CLAIM_INFIX}`))
      await rm(join(directory, name), { force: true });
};

/** Forget what is remembered of a schedule that was deleted, before one is made under its name. */
export const forgetSchedule = (ref: ScheduleRef): Effect.Effect<void> =>
  Effect.promise(async () => {
    const directory = directoryOf(ref);
    await forget(directory, await readdir(directory).catch(() => []), ref.schedule);
  });

/** Forget the project's schedules that are not among `existing`: one made later under the same name is a
 * new one. */
export const forgetOthers = (project: ProjectRef, existing: ReadonlySet<string>): Effect.Effect<void> =>
  Effect.tryPromise(async () => {
    const directory = directoryOf(project);
    const names = await readdir(directory).catch(() => []);
    for (const name of names) {
      if (!name.endsWith(STATE_SUFFIX)) continue;
      const id = name.slice(0, -STATE_SUFFIX.length);
      if (!existing.has(id)) await forget(directory, names, id);
    }
  }).pipe(Effect.ignore);
