/**
 * One run of a schedule: its text, given to an agent of the project in the background. That is a new agent,
 * or the project's standing one. The agent decides what the text takes. Work on a repository's code goes in
 * a change, which it makes itself.
 *
 * A run is skipped until the last one is finished: its agent has stopped, and every change it made is
 * completed or cancelled. The terminal of an agent that is done is closed as the next run starts, so a
 * schedule has one at most; the standing agent is not a schedule's to close. A start that fails is
 * recorded with the reason and not tried again.
 */
import { Effect, Result, Semaphore } from "effect";

import { isFinished } from "@corvi/changes/record";
import { InternalError } from "@corvi/contracts/errors";
import { PROJECT_FILE, type ProjectDto } from "@corvi/contracts/projects";
import type { ScheduleRunDto } from "@corvi/contracts/schedules";

import { announce } from "../../capabilities/bus.ts";
import { messageOf } from "../../capabilities/effect/support.ts";
import { readChange } from "../../change/server/index.ts";
import { recordEvent } from "../../event-log/server/record.ts";
import { StandingAgentBusy } from "../../projects/server/standing-agent.ts";
import type { Workspace } from "../../workspace/server/index.ts";
import { projectAgents, type ProjectAgents } from "./agents.ts";
import type { Schedule } from "./file.ts";
import { lastStarted, readState, updateState, withRun } from "./state.ts";
import { refOf } from "./store.ts";

/** One run at a time, a due one and one asked for by hand alike: the second then finds the first's agent. */
const oneRunAtATime = Semaphore.makeUnsafe(1);

export type RunRequest = {
  readonly workspace: Workspace;
  readonly project: ProjectDto;
  /** The schedule's id. */
  readonly id: string;
  readonly schedule: Schedule;
  /** When it was due, or asked for. */
  readonly at: Date;
  readonly manual: boolean;
  /** The projects' agents; the terminal host's by default. */
  readonly agents?: ProjectAgents;
};

const promptOf = ({ workspace, project, schedule }: RunRequest): string =>
  [
    `You are an agent of the Corvi project "${project.title}" (${project.id}), in the workspace "${workspace.name}" (${workspace.id}). Your working directory is the project's folder. Read ${PROJECT_FILE} there first. Your session does not last: what a later one must remember goes in a file there. Corvi commits it by itself.`,
    `This is a run of the schedule "${schedule.title}", and nobody may be watching. It asks:`,
    schedule.text,
    "Work on a repository's code belongs in a change, not in this folder. Make one with the Corvi MCP `change` tool's `create` (`corvi change create` in a shell): give it the work as its plan, the repositories it needs, and `startAgent`. An agent of its own then does the work, so do not wait for it. When nothing needs doing, make no change. End by saying in a sentence what you did.",
  ].join("\n\n");

/** How long an agent that was started and has not reported counts as working: it reports at its first turn. */
const STARTS_UP_MS = 60_000;

/** What of the last run is not finished: a sentence, and the change when it is one. */
type Unfinished = { readonly detail: string; readonly change?: string };

const unfinished = (
  project: ProjectDto,
  last: ScheduleRunDto,
  agents: ProjectAgents,
): Effect.Effect<Unfinished | undefined, InternalError> =>
  Effect.gen(function* () {
    for (const id of last.changes ?? []) {
      const change = yield* readChange(id).pipe(
        Effect.mapError((error) => new InternalError({ message: messageOf(error) })),
      );
      // One that is gone holds nothing up.
      if (change !== null && !isFinished(change))
        return { detail: `a change of an earlier run is still open: ${change.title ?? id}`, change: id };
    }
    // The standing agent has had other work since: it is asked whether it is free, not whether it is done.
    if (last.window === undefined || last.standing === true) return undefined;
    const { window } = last;
    const state = yield* agents
      .stateOf(window)
      .pipe(Effect.mapError((error) => new InternalError({ message: error.message })));
    if (state === "working") return { detail: "the agent of an earlier run is still working" };
    if (state === "unheard" && Date.now() - Date.parse(last.startedAt ?? last.at) < STARTS_UP_MS)
      return { detail: "the agent of an earlier run is still starting" };
    if (state === "input") return { detail: "the agent of an earlier run waits for your input" };
    // Its answer is in its transcript. One that cannot be closed is left there.
    if (state === "done") yield* agents.close(project, window).pipe(Effect.ignore);
    return undefined;
  });

/** Run a schedule now, and say how that went: what goes wrong is in the answer, and remembered. Only a
 * standing agent that is busy is a failure, after which nothing has happened. */
export const runSchedule = (
  request: RunRequest,
): Effect.Effect<ScheduleRunDto, InternalError | StandingAgentBusy> =>
  oneRunAtATime.withPermits(1)(
    Effect.gen(function* () {
      const { workspace, project, id, schedule, at, manual, agents = projectAgents } = request;
      const ref = refOf(project, id);
      const about = { workspace: project.workspace, project: project.id };
      const base = { at: at.toISOString(), ...(manual ? { manual } : {}) };

      const last = lastStarted(yield* readState(ref));
      const standing = schedule.agent === "standing";
      const holding = last === undefined ? undefined : yield* unfinished(project, last, agents);
      if (holding !== undefined) {
        const { detail, change } = holding;
        const run: ScheduleRunDto = {
          ...base,
          outcome: "skipped",
          detail,
          ...(change === undefined ? {} : { changes: [change] }),
        };
        // Whoever asked for it is told, and nothing was due: there is nothing to remember.
        if (manual) return run;
        yield* updateState(ref, (state) => withRun(state, run));
        recordEvent({
          kind: "schedule.skipped",
          ...about,
          ...(change === undefined ? {} : { change }),
          title: `${schedule.title} was skipped`,
          detail,
        });
        announce("projects");
        return run;
      }

      const prompt = promptOf(request);
      const started = yield* Effect.result(
        standing ? agents.tell(workspace, project, prompt) : agents.start(workspace, project, prompt),
      );
      if (Result.isFailure(started) && started.failure._tag === "StandingAgentBusy")
        return yield* started.failure;
      const run: ScheduleRunDto = Result.isFailure(started)
        ? { ...base, outcome: "failed", detail: started.failure.message }
        : {
            ...base,
            outcome: "started",
            window: started.success,
            ...(standing ? { standing } : {}),
            startedAt: new Date().toISOString(),
          };
      yield* updateState(ref, (state) => withRun(state, run));
      recordEvent({
        kind: Result.isFailure(started) ? "schedule.failed" : "schedule.started",
        ...about,
        title: Result.isFailure(started) ? `${schedule.title} failed to start` : `${schedule.title} started`,
        ...(run.detail === undefined ? {} : { detail: run.detail }),
      });
      announce("projects");
      return run;
    }),
  );
