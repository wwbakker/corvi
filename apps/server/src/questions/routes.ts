/** A change's questions and its agent's inbox, and the Questions page's overview.
 *
 * The routes only decode, call and encode: the rules are `./model.ts`, the file is
 * `./server/store.ts`. Every write says `questions` on the stream, so the page, the sidebar's
 * count and a change's card follow an agent's `ask` at once. */
import { Effect } from "effect";

import { BadRequestError } from "@corvi/contracts/errors";
import {
  QuestionsAnswerRequestSchema,
  QuestionsAskRequestSchema,
  type QuestionsOverviewChangeDto,
  type QuestionsOverviewDto,
} from "@corvi/contracts/questions";
import { isFinished } from "@corvi/changes/record";

import { announce } from "../capabilities/bus.ts";
import { runRoute } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json, withChange, workspaceParam } from "../capabilities/web.ts";
import { listChanges } from "../change/server/index.ts";
import { workspaceById, workspaceOf } from "../workspace/server/index.ts";
import { questionsModeOf } from "./server/mode.ts";
import { nextNotice, pushUnread } from "./server/push.ts";
import { staleWindows } from "./server/windows.ts";
import { answer, ask, questionsOf, readUnread, withdraw } from "./server/store.ts";

const questionId = (raw: string): Effect.Effect<number, BadRequestError> => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0
    ? Effect.succeed(id)
    : Effect.fail(new BadRequestError({ message: `not a question's number: ${raw}` }));
};

const announced = <A>(value: A): A => {
  announce("questions");
  return value;
};

export const questionsRoutes = guard({
  "/api/changes/:id/questions": {
    GET: (req) => withChange(req.params.id, (change) => Effect.map(questionsOf(change), json)),
    // An agent asks: the questions are added, and it goes on working on its recommendations.
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, QuestionsAskRequestSchema);
          const questions = yield* ask(change, body.questions, body.session);
          return json(announced({ questions }), 201);
        }),
      ),
  },

  // The user's answers for one change, together. An answer that changes what the agent works on
  // is put in its inbox, and a pane that sits at its prompt is told at once.
  "/api/changes/:id/questions/answers": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, QuestionsAnswerRequestSchema);
          const { view, changed } = yield* answer(change, body.answers);
          announce("questions");
          if (changed) yield* pushUnread(change);
          return json(view);
        }),
      ),
  },

  "/api/changes/:id/questions/:question/withdraw": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const id = yield* questionId(req.params.question);
          return json(announced(yield* withdraw(change, id)));
        }),
      ),
  },

  // How many answers the agent has not read: what each of its tool results' notice is made from.
  "/api/changes/:id/inbox": {
    GET: (req) =>
      withChange(req.params.id, (change) =>
        Effect.map(questionsOf(change), (view) => json({ unread: view.unread })),
      ),
  },

  // The unread items, read by this call.
  "/api/changes/:id/inbox/read": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.map(readUnread(change), (items) => {
          // Reading an empty inbox changed nothing: no page has anything to read again.
          if (items.length > 0) announce("questions");
          return json({ items });
        }),
      ),
  },

  // A harness extension's long poll: the notice to submit into its own session once that sits
  // idle with unread answers. Parked up to four minutes (the gateway knows it as a parked read).
  "/api/changes/:id/inbox/next": {
    GET: (req) =>
      withChange(
        req.params.id,
        (change) =>
          Effect.gen(function* () {
            const query = new URL(req.url).searchParams;
            const sessionId = query.get("session") ?? "";
            const incarnation = Number(query.get("incarnation") ?? "");
            if (sessionId === "" || !Number.isInteger(incarnation) || incarnation < 0) {
              return yield* new BadRequestError({ message: "inbox next needs session and incarnation" });
            }
            return json(yield* nextNotice(change, { sessionId, incarnation }));
          }),
        // A client that hangs up interrupts the park rather than leaving it to the horizon.
        { signal: req.signal },
      ),
  },

  // The Questions page: a workspace's active changes (`?workspace=*`: every workspace's, for a client
  // that lists all of the server's changes together, as the phone does), each with its questions and whether its
  // agent can ask through Corvi at all. A change whose file cannot be read is listed without
  // questions rather than failing the page.
  "/api/questions": {
    GET: (req) =>
      runRoute(
        Effect.gen(function* () {
          const asked = workspaceParam(req);
          const only = asked === "*" ? undefined : workspaceById(asked).id;
          const changes: QuestionsOverviewChangeDto[] = [];
          for (const change of yield* listChanges()) {
            if (isFinished(change)) continue;
            if (only !== undefined && workspaceOf(change).id !== only) continue;
            const view = yield* questionsOf(change).pipe(
              Effect.orElseSucceed(() => ({ questions: [], unread: 0 })),
            );
            const mode = yield* questionsModeOf(change);
            const stale = yield* staleWindows(change, mode);
            changes.push({
              id: change.id,
              title: change.title ?? change.id,
              mode,
              questions: view.questions,
              ...(stale.length === 0 ? {} : { staleWindows: stale }),
            });
          }
          const overview: QuestionsOverviewDto = {
            changes,
            open: changes.reduce(
              (count, change) => count + change.questions.filter((one) => one.state === "open").length,
              0,
            ),
          };
          return json(overview);
        }),
      ),
  },
});
