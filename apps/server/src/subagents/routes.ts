/** The subagent routes: the profiles a change can run, and the instance operations
 * the CLI and the harness extension drive.
 *
 * Files are the source of truth for profiles, exactly like scripts and prompts. Instances are the server's
 * own records and messages; the extension relays turns through `next`/`turn`, and the CLI drives
 * create/open/close/send/await/result. */
import { Effect } from "effect";
import { BadRequestError } from "@corvi/contracts/errors";

import {
  SubagentCreateRequestSchema,
  SubagentOpenRequestSchema,
  SubagentSendRequestSchema,
  SubagentTurnRequestSchema,
} from "@corvi/contracts/subagents";
import { bodyAs, guard, json, optionalBodyAs, withChange } from "../capabilities/web.ts";
import { changeOwner } from "../terminals/server/index.ts";
import { paneScreen, screenLinesOf } from "../terminals/server/pane-screen.ts";
import type { Change } from "@corvi/changes/record";
import type { RouteRunOptions } from "../capabilities/effect/run.ts";
import { SubagentPresence, SubagentPresenceLive } from "./server/presence.ts";
import { whileAwaiting } from "../pools/server/awaiting.ts";
import { profilesFor } from "./server/run.ts";
import {
  closeSubagent,
  createSubagent,
  listSubagents,
  openSubagent,
  showSubagent,
} from "./server/instances.ts";
import {
  nextForSubagent,
  recordTurn,
  resultOfSubagent,
  sendToSubagent,
  awaitReady,
  type AwaitInput,
} from "./server/turns.ts";

/** The long-poll query: which subagents (`id`, repeated — empty means every subagent of the
 * change), whether to await any or all of them, an explicit `turn` target, and the `wait` in seconds. Pure: the turn is a
 * plain positive message number or missing, so `0x10`/`1e3` become a bad request in `awaitReady`
 * rather than a silently converted turn; `wait` likewise. */
const awaitInputOf = (url: string): AwaitInput => {
  const params = new URL(url).searchParams;
  const ids = params.getAll("id").filter((one) => one !== "");
  const mode = params.get("all") === "1" ? "all" : "any";
  const turnRaw = params.get("turn");
  const turn = turnRaw === null ? undefined : /^\d+$/.test(turnRaw) ? Number(turnRaw) : Number.NaN;
  // `wait`, in whole seconds: how long to park (0 answers at once), cut to the long poll's limit.
  const waitRaw = params.get("wait");
  const waitMs = waitRaw === null ? undefined : /^\d+$/.test(waitRaw) ? Number(waitRaw) * 1000 : Number.NaN;
  return { ids, mode, ...(turn === undefined ? {} : { turn }), ...(waitMs === undefined ? {} : { waitMs }) };
};

/** `withChange`, with the presence the subagent operations read: the real terminal host's. */
const withSubagents = (
  id: string,
  effect: (change: Change) => Effect.Effect<Response, unknown, SubagentPresence>,
  options?: RouteRunOptions,
): Promise<Response> =>
  withChange(id, (change) => Effect.provide(effect(change), SubagentPresenceLive), options);

export const subagentsRoutes = guard({
  "/api/changes/:id/subagent-profiles": {
    GET: (req) => withSubagents(req.params.id, (change) => Effect.map(profilesFor(change), json)),
  },

  "/api/changes/:id/subagents": {
    GET: (req) =>
      withSubagents(req.params.id, (change) =>
        Effect.map(listSubagents(change), (instances) => json({ instances })),
      ),
    POST: (req) =>
      withSubagents(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, SubagentCreateRequestSchema);
          const key = req.headers.get("idempotency-key") ?? undefined;
          return json(yield* createSubagent(change, body, undefined, key), 201);
        }),
      ),
  },

  // The await lives before the `:subagent` routes by score (two literal segments more), so a
  // literal `await` is never read as a subagent id.
  // A parked long poll: a client that hangs up interrupts it (`req.signal`), freeing its waiter
  // subscriptions and re-check loop at once rather than at the horizon.
  "/api/changes/:id/subagents/await": {
    GET: (req) =>
      withSubagents(
        req.params.id,
        (change) =>
          Effect.map(
            // The pane whose agent waits, when one does: parked here, it holds no active slot.
            whileAwaiting(
              req.headers.get("x-corvi-session") ?? undefined,
              awaitReady(change, awaitInputOf(req.url)),
            ),
            json,
          ),
        { signal: req.signal },
      ),
  },

  "/api/changes/:id/subagents/:subagent": {
    GET: (req) =>
      withSubagents(req.params.id, (change) => Effect.map(showSubagent(change, req.params.subagent), json)),
  },

  "/api/changes/:id/subagents/:subagent/open": {
    POST: (req) =>
      withSubagents(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* optionalBodyAs(req, SubagentOpenRequestSchema);
          return json(yield* openSubagent(change, req.params.subagent, undefined, body?.queue === true));
        }),
      ),
  },

  "/api/changes/:id/subagents/:subagent/close": {
    POST: (req) =>
      withSubagents(req.params.id, (change) => Effect.map(closeSubagent(change, req.params.subagent), json)),
  },

  // What the subagent's pane shows, or last showed when its window ended.
  "/api/changes/:id/subagents/:subagent/screen": {
    GET: (req) =>
      withSubagents(req.params.id, (change) =>
        Effect.gen(function* () {
          const lines = yield* screenLinesOf(req.url);
          const { id } = yield* showSubagent(change, req.params.subagent);
          return json(yield* paneScreen(changeOwner(change.id), { subagent: id }, lines));
        }),
      ),
  },

  "/api/changes/:id/subagents/:subagent/messages": {
    POST: (req) =>
      withSubagents(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, SubagentSendRequestSchema);
          const key = req.headers.get("idempotency-key") ?? undefined;
          const message = yield* sendToSubagent(
            change,
            req.params.subagent,
            body.text,
            body.from ?? "orchestrator",
            key,
            undefined,
            body.queue === true,
          );
          return json(message, 201);
        }),
      ),
  },

  "/api/changes/:id/subagents/:subagent/result": {
    GET: (req) =>
      withSubagents(req.params.id, (change) =>
        Effect.gen(function* () {
          const turnRaw = new URL(req.url).searchParams.get("turn");
          // A plain positive message number or nothing; `0x10` is not a turn.
          if (turnRaw !== null && !/^\d+$/.test(turnRaw)) {
            return yield* new BadRequestError({ message: "turn needs a positive message number" });
          }
          const turn = turnRaw === null ? undefined : Number(turnRaw);
          if (turn !== undefined && turn < 1) {
            return yield* new BadRequestError({ message: "turn needs a positive message number" });
          }
          return json(yield* resultOfSubagent(change, req.params.subagent, turn));
        }),
      ),
  },

  // Parked like `await`, and interrupted the same way when its client hangs up.
  "/api/changes/:id/subagents/:subagent/next": {
    GET: (req) =>
      withSubagents(
        req.params.id,
        (change) =>
          Effect.gen(function* () {
            const afterRaw = new URL(req.url).searchParams.get("after");
            const after = afterRaw === null ? undefined : Number(afterRaw);
            return json(
              yield* nextForSubagent(change, req.params.subagent, Number.isFinite(after) ? after : undefined),
            );
          }),
        { signal: req.signal },
      ),
  },

  "/api/changes/:id/subagents/:subagent/turn": {
    POST: (req) =>
      withSubagents(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, SubagentTurnRequestSchema);
          const key = req.headers.get("idempotency-key") ?? undefined;
          return json(
            yield* recordTurn(change, req.params.subagent, {
              text: body.text,
              ...(key === undefined ? {} : { key }),
              ...(body.pane === undefined ? {} : { pane: body.pane }),
              ...(body.inReplyTo === undefined ? {} : { inReplyTo: body.inReplyTo }),
              ...(body.failed === undefined ? {} : { failed: body.failed }),
            }),
            201,
          );
        }),
      ),
  },
});
