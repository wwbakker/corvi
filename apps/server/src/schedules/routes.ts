/** A project's schedules: listed, made, edited, and run by hand. Deleting one is deleting its file. */
import { Effect, Result } from "effect";

import { BadRequestError, ConflictError } from "@corvi/contracts/errors";
import { ScheduleCreateSchema, ScheduleUpdateSchema } from "@corvi/contracts/schedules";

import { announce } from "../capabilities/bus.ts";
import { runRoute } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json } from "../capabilities/web.ts";
import { inWorkspace } from "../projects/request.ts";
import { readOpenProject, readProject } from "../projects/server/store.ts";
import { nextTimes, parseTiming } from "./server/file.ts";
import { runSchedule } from "./server/start.ts";
import {
  createSchedule,
  listSchedules,
  readSchedule,
  readScheduleFile,
  updateSchedule,
} from "./server/store.ts";

const TIMES_SHOWN = 3;

export const schedulesRoutes = guard({
  // What a cron expression means, while it is typed.
  "/api/schedules/next": {
    GET: (req) =>
      runRoute(
        Effect.gen(function* () {
          const params = new URL(req.url).searchParams;
          const timing = parseTiming(params.get("cron") ?? "", params.get("timezone")?.trim() || undefined);
          if (Result.isFailure(timing)) return yield* new BadRequestError({ message: timing.failure });
          const next = nextTimes(timing.success, new Date(), TIMES_SHOWN);
          return json({ next: next.map((time) => time.toISOString()) });
        }),
      ),
  },

  "/api/projects/:id/schedules": {
    GET: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const project = yield* readProject(workspace.id, req.params.id);
          return json({ schedules: yield* listSchedules(project) });
        }),
      ),
    POST: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const project = yield* readOpenProject(workspace.id, req.params.id);
          const schedule = yield* createSchedule(project, yield* bodyAs(req, ScheduleCreateSchema));
          announce("projects");
          return json(schedule, 201);
        }),
      ),
  },

  "/api/projects/:id/schedules/:schedule": {
    PATCH: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const project = yield* readOpenProject(workspace.id, req.params.id);
          const edit = yield* bodyAs(req, ScheduleUpdateSchema);
          const schedule = yield* updateSchedule(project, req.params.schedule, edit);
          announce("projects");
          return json(schedule);
        }),
      ),
  },

  // Answered once its agent is started. It does not move the schedule's own times.
  "/api/projects/:id/schedules/:schedule/run": {
    POST: (req) =>
      inWorkspace(req, (workspace) =>
        Effect.gen(function* () {
          const project = yield* readOpenProject(workspace.id, req.params.id);
          const { id, read } = yield* readScheduleFile(project, req.params.schedule);
          if (Result.isFailure(read)) return yield* new BadRequestError({ message: read.failure.join("; ") });
          const run = yield* runSchedule({
            workspace,
            project,
            id,
            schedule: read.success,
            at: new Date(),
            manual: true,
          }).pipe(
            Effect.catchTag("StandingAgentBusy", ({ message }) =>
              Effect.fail(new ConflictError({ message })),
            ),
          );
          if (run.outcome === "skipped")
            return yield* new ConflictError({ message: run.detail ?? "skipped" });
          return json(yield* readSchedule(project, id));
        }),
      ),
  },
});
