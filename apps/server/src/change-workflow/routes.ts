/** A change's workflow, and the workflow template and workflow step files it is built from.
 *
 * The routes only decode, call and encode: what an operation means lives in
 * `@corvi/change-workflow`, and reading and writing the change's file in `./server/workflow.ts`.
 * Every write says the workflow changed on the stream at once, so an open page or sidebar badge
 * follows an agent's `done` without waiting for the watcher's next look.
 *
 * A move that begins work on a step naming a phase — a finished step's move, a jump, continuing past
 * a halt, an attach — then moves the change to that phase, through the same edit the change's
 * phase menu makes. Arriving at a step halted before is not beginning it: the phase waits too. */
import { Effect, Schema } from "effect";

import {
  WorkflowAttachRequestSchema,
  WorkflowFileRefSchema,
  WorkflowFileWriteSchema,
  WorkflowGuidePart,
  WorkflowOperationRequestSchema,
  WorkflowRepositoryFileRefSchema,
  WorkflowRepositoryFileWriteSchema,
  WorkflowSaveAsRequestSchema,
  WorkflowWriteRequestSchema,
  type ChangeWorkflowResponseDto,
  type WorkflowPointersDto,
  type WorkflowRefusalDto,
} from "@corvi/contracts/change-workflow";
import { isFinished, type Change } from "@corvi/changes/record";
import { stepOf } from "@corvi/change-workflow/transitions";
import { announce } from "../capabilities/bus.ts";
import { runRoute } from "../capabilities/effect/run.ts";
import type { MarkdownFileStore } from "../capabilities/markdownFiles.ts";
import { bodyAs, guard, json, queryAs, withChange } from "../capabilities/web.ts";
import { patchChange } from "../change/routes.ts";
import { listChanges, readChange } from "../change/server/index.ts";
import { workflowStepFiles, workflowTemplateFiles } from "./server/files.ts";
import {
  attachTemplate,
  detachWorkflow,
  guideFor,
  libraryFor,
  operateOn,
  pointerOf,
  replaceWith,
  saveAsTemplate,
  workflowOf,
  type WorkflowRefused,
} from "./server/workflow.ts";

const GuideQuery = Schema.Struct({ part: WorkflowGuidePart });

/** Say it on the stream, then answer. */
const announced = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<Response, E> =>
  Effect.map(effect, (value) => {
    announce("changes");
    return json(value);
  });

/** A refusal by the workflow's own rules is a 400 that also names its reason, so a surface can act
 * on why (the CLI says where a note goes) without reading the workflow again. */
const refusalResponse = (refused: WorkflowRefused): Effect.Effect<Response> =>
  Effect.succeed(json({ error: refused.message, reason: refused.reason } satisfies WorkflowRefusalDto, 400));

/** After an arrival: put the change in the phase the step names. The record is read again
 * first — the one the route started from may be older than the workflow write — and a refused
 * phase write is logged, not the move's failure: the workflow already moved. Editing the
 * workflow is never an arrival, so a phase set by hand stays until the workflow next moves. */
const followPhase = (
  change: Change,
  response: ChangeWorkflowResponseDto,
): Effect.Effect<ChangeWorkflowResponseDto> =>
  Effect.gen(function* () {
    const workflow = response.workflow;
    if (workflow === null || !workflow.active || workflow.status !== "running") return response;
    const phase = stepOf(workflow, workflow.current)?.phase;
    if (phase === undefined) return response;
    const fresh = yield* readChange(change.id).pipe(Effect.orElseSucceed(() => null));
    if (fresh === null || isFinished(fresh) || phase === (fresh.state ?? "Implementation")) return response;
    const moved = yield* Effect.result(patchChange(fresh, { state: phase }));
    if (moved._tag === "Failure")
      console.error(`could not move ${change.id} to ${phase} with its workflow: ${moved.failure.message}`);
    return response;
  });

/** The four routes of one file kind: the page's scopes, and one change's checkouts. */
const fileRoutes = <P extends string, C extends string>(
  pagePath: P,
  changePath: C,
  files: MarkdownFileStore,
) =>
  ({
    [pagePath]: {
      GET: () => runRoute(Effect.map(files.list(), json)),
      PUT: (req: Request) =>
        runRoute(
          Effect.gen(function* () {
            const body = yield* bodyAs(req, WorkflowFileWriteSchema);
            return json(yield* files.write(body.scope, body.workspace, body.id, body.text));
          }),
        ),
      DELETE: (req: Request) =>
        runRoute(
          Effect.gen(function* () {
            const ref = yield* queryAs(req, WorkflowFileRefSchema, "scope and id are required");
            return json(yield* files.remove(ref.scope, ref.workspace, ref.id));
          }),
        ),
    },
    [changePath]: {
      GET: (req: Request & { params: { id: string } }) =>
        withChange(req.params.id, (change) => Effect.map(files.listRepositories(change), json)),
      PUT: (req: Request & { params: { id: string } }) =>
        withChange(req.params.id, (change) =>
          Effect.gen(function* () {
            const body = yield* bodyAs(req, WorkflowRepositoryFileWriteSchema);
            return json(yield* files.writeRepository(change, body.repository, body.id, body.text));
          }),
        ),
      DELETE: (req: Request & { params: { id: string } }) =>
        withChange(req.params.id, (change) =>
          Effect.gen(function* () {
            const ref = yield* queryAs(
              req,
              WorkflowRepositoryFileRefSchema,
              "repository and id are required",
            );
            return json(yield* files.removeRepository(change, ref.repository, ref.id));
          }),
        ),
    },
  }) as const;

export const changeWorkflowRoutes = guard({
  "/api/changes/:id/workflow": {
    GET: (req) => withChange(req.params.id, (change) => Effect.map(workflowOf(change), json)),
    // The whole file, from the page's editor or `workflow import`: refused when it moved since the
    // revision the writer read.
    PUT: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, WorkflowWriteRequestSchema);
          return yield* announced(replaceWith(change, body.text, body.revision)).pipe(
            Effect.catchTag("WorkflowRefused", refusalResponse),
          );
        }),
      ),
    DELETE: (req) => withChange(req.params.id, (change) => announced(detachWorkflow(change))),
  },

  "/api/changes/:id/workflow/operations": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, WorkflowOperationRequestSchema);
          return yield* Effect.gen(function* () {
            const { response, arrived } = yield* operateOn(change, body.operation, body.by);
            return yield* announced(arrived ? followPhase(change, response) : Effect.succeed(response));
          }).pipe(Effect.catchTag("WorkflowRefused", refusalResponse));
        }),
      ),
  },

  "/api/changes/:id/workflow/attach": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, WorkflowAttachRequestSchema);
          return yield* announced(
            Effect.flatMap(attachTemplate(change, body.template, body.by ?? "user"), (response) =>
              followPhase(change, response),
            ),
          );
        }),
      ),
  },

  "/api/changes/:id/workflow/save-as": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, WorkflowSaveAsRequestSchema);
          // Saving a step to the catalogue also writes the change's workflow (the step's origin).
          return yield* announced(saveAsTemplate(change, body));
        }),
      ),
  },

  // What an agent reads: `?part=overview` once, `?part=step` on arriving at each step.
  "/api/changes/:id/workflow/guide": {
    GET: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const query = yield* queryAs(req, GuideQuery, "part is overview or step");
          return json(yield* guideFor(change, query.part));
        }),
      ),
  },

  // The workflow templates a change can attach and the workflow steps its toolbox offers.
  "/api/changes/:id/workflow/library": {
    GET: (req) => withChange(req.params.id, (change) => Effect.map(libraryFor(change), json)),
  },

  // Every live change's position, for the sidebar's badges: one request, not one per change.
  "/api/workflow-pointers": {
    GET: () =>
      runRoute(
        Effect.gen(function* () {
          const pointers: Record<string, WorkflowPointersDto[string]> = {};
          for (const change of yield* listChanges()) {
            if (isFinished(change)) continue;
            const pointer = yield* pointerOf(change);
            if (pointer !== undefined) pointers[change.id] = pointer;
          }
          return json(pointers);
        }),
      ),
  },

  ...fileRoutes(
    "/api/workflow-templates/files",
    "/api/changes/:id/workflow-template-files",
    workflowTemplateFiles,
  ),
  ...fileRoutes("/api/workflow-steps/files", "/api/changes/:id/workflow-step-files", workflowStepFiles),
});
