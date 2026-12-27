/** The loop that runs what is due, for as long as the server runs. Nothing runs while no server does:
 * the first look after that finds the latest time that passed. */
import { Effect, Result, Schedule } from "effect";

import type { CorviError } from "@corvi/contracts/errors";
import type { ProjectDto } from "@corvi/contracts/projects";

import { listProjects } from "../../projects/server/store.ts";
import { workspaces, type Workspace } from "../../workspace/server/index.ts";
import { projectAgents, type ProjectAgents } from "./agents.ts";
import { runSchedule } from "./start.ts";
import { claimRun, forgetOthers, releaseRun } from "./state.ts";
import { lookAtSchedule, refOf, scheduleFiles, type ScheduleFile } from "./store.ts";

export type LookOptions = {
  readonly now: Date;
  /** The projects' agents; the terminal host's by default. */
  readonly agents?: ProjectAgents;
};

const runWhenDue = (
  workspace: Workspace,
  project: ProjectDto,
  { id, read }: ScheduleFile,
  { now, agents = projectAgents }: LookOptions,
): Effect.Effect<void, CorviError> =>
  Effect.gen(function* () {
    // Somebody may be in the middle of an edit: what is remembered of it stays.
    if (Result.isFailure(read)) return;
    const schedule = read.success;
    const look = yield* lookAtSchedule(project, id, schedule, now);
    if (look._tag !== "Due") return;
    // Left as due: a later look finds it again, or a later time in its place.
    if (schedule.waitForSlot === true && !(yield* agents.slotFree(workspace, project))) return;
    if (schedule.agent === "standing" && !(yield* agents.standingFree(project))) return;
    const ref = refOf(project, id);
    const since = yield* claimRun(ref, look.at);
    if (since === undefined) return;
    yield* runSchedule({
      workspace,
      project,
      id,
      schedule,
      at: look.at,
      manual: false,
      agents,
      // Somebody gave the standing agent other work just now: the run is as due as it was.
    }).pipe(Effect.catchTag("StandingAgentBusy", () => releaseRun(ref, look.at, since)));
  });

/** What went wrong with a schedule or a project last time: said once, not at every look. */
const said = new Map<string, string>();

const logged = (
  what: string,
  effect: Effect.Effect<void, { readonly message: string }>,
): Effect.Effect<void> =>
  effect.pipe(
    Effect.tap(() => Effect.sync(() => said.delete(what))),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (said.get(what) !== error.message) console.error(`${what}: ${error.message}`);
        said.set(what, error.message);
      }),
    ),
  );

const lookAtProject = (
  workspace: Workspace,
  project: ProjectDto,
  options: LookOptions,
): Effect.Effect<void> =>
  logged(
    `the schedules of ${project.path}`,
    Effect.gen(function* () {
      const files = yield* scheduleFiles(project);
      yield* forgetOthers(
        { workspace: workspace.id, project: project.id },
        new Set(files.map((file) => file.id)),
      );
      for (const file of files)
        yield* logged(`${project.path}/${file.file}`, runWhenDue(workspace, project, file, options));
    }),
  );

/** One look at the schedules of every project this server hosts. */
export const lookAtSchedules = (options: LookOptions): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (const workspace of workspaces()) {
      if (workspace.remote !== undefined) continue;
      const projects = yield* listProjects(workspace.id).pipe(Effect.orElseSucceed(() => []));
      for (const project of projects) yield* lookAtProject(workspace, project, options);
    }
  });

export const schedulesLoop: Effect.Effect<void> = Effect.suspend(() =>
  lookAtSchedules({ now: new Date() }),
).pipe(
  Effect.catchCause((cause) => Effect.sync(() => console.error("could not look at the schedules:", cause))),
  Effect.repeat(Schedule.spaced("30 seconds")),
  Effect.asVoid,
);
