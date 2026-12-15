/** The Harness profiles page's routes: the files the page edits, the resolved views beside
 * them, and the new-terminal dialog's harness window and the sessions it can resume. */
import { isAbsolute, join } from "node:path";
import { Effect } from "effect";

import { OpenHarnessWindowSchema } from "@corvi/contracts/harness-profiles";
import { BadRequestError, InternalError } from "@corvi/contracts/errors";
import { AbsolutePath } from "@corvi/contracts/paths";
import { AgentTranscripts, TRANSCRIPTS_DIRECTORY } from "@corvi/agents/transcripts";
import { subagentsDir } from "@corvi/agents/node";
import { bodyAs, guard, json, withChange } from "../capabilities/web.ts";
import { runtimeConfig } from "../workspace/server/index.ts";
import { runRoute } from "../capabilities/effect/run.ts";
import { harnessProfileSummaryFor, harnessProfilesFor } from "./server/views.ts";
import { harnessProfileDiscoveryFor } from "./server/selection.ts";
import { describeReferenceProblem, resolveReference } from "@corvi/markdown/scoped";
import { openHarnessWindow } from "./server/env.ts";
import { listWindows } from "../terminals/server/index.ts";
import { harnessProfileChoices } from "./server/choices.ts";
import { currentAvailabilityInputs, harnessCatalog } from "./server/availability.ts";
import { changeOwner } from "../terminals/server/owner.ts";
import { changeDir } from "../change/server/index.ts";
import { agentTranscriptsLayer } from "../change/lifecycle-layer.ts";

export const harnessProfileRoutes = guard({
  // Every harness this server has, whether each can be offered on this machine, and which one is
  // the default: in one workspace's settings with `?workspace=`, else in the global ones.
  "/api/harnesses": {
    GET: (req) => {
      const id = new URL(req.url).searchParams.get("workspace") ?? undefined;
      const workspace =
        id === undefined ? undefined : runtimeConfig().workspaces.find((one) => one.id === id);
      if (id !== undefined && workspace === undefined) {
        return runRoute(Effect.fail(new BadRequestError({ message: `no such workspace: ${id}` })));
      }
      return runRoute(Effect.sync(() => json(harnessCatalog(currentAvailabilityInputs(workspace)))));
    },
  },
  "/api/harness-profiles": {
    GET: (req) => {
      const params = new URL(req.url).searchParams;
      const workspace = params.get("workspace") ?? undefined;
      if (
        workspace !== undefined &&
        !runtimeConfig().workspaces.some((candidate) => candidate.id === workspace)
      ) {
        return runRoute(Effect.fail(new BadRequestError({ message: `no such workspace: ${workspace}` })));
      }
      const repositories = params.getAll("repository").filter((path) => path !== "");
      const trackedRepositories = params.getAll("trackedRepository").filter((path) => path !== "");
      // A repository the wizard names must be an absolute checkout path; a bare word would make a
      // key that launch discovery cannot resolve.
      if ([...repositories, ...trackedRepositories].some((path) => !isAbsolute(path))) {
        return runRoute(Effect.fail(new BadRequestError({ message: "repository must be an absolute path" })));
      }
      return runRoute(
        Effect.map(
          harnessProfileChoices({
            ...(workspace === undefined ? {} : { workspace }),
            repositories,
            trackedRepositories,
          }),
          json,
        ),
      );
    },
  },

  // `?reference=` keeps only the profile a reference names — a key, a path or a name — as any
  // reference in a file reads; one that names none or several is refused with why.
  "/api/changes/:id/harness-profiles": {
    GET: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const params = new URL(req.url).searchParams;
          const views = params.get("views") !== "0";
          const reference = params.get("reference");
          if (reference === null) return json(yield* harnessProfilesFor(change, { views }));
          const discovery = yield* harnessProfileDiscoveryFor(change);
          const match = resolveReference(
            discovery.all.map((profile) => ({ file: profile, key: profile.key })),
            reference,
          );
          const problem = describeReferenceProblem("harness profile", reference, match);
          if (match.kind !== "one") {
            return yield* new BadRequestError({ message: problem ?? `no harness profile "${reference}"` });
          }
          return json(yield* harnessProfileSummaryFor(change, match.entry.key, { views }));
        }),
      ),
  },

  // The sessions an agent ran in the change that the dialog can resume: the change's own
  // terminals' and its checkouts', not its subagents' (they resume their own) nor the copies kept
  // when it was archived.
  "/api/changes/:id/harness-sessions": {
    GET: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const transcripts = yield* AgentTranscripts;
          const root = changeDir(change);
          const sessions = yield* transcripts
            .sessions({
              from: AbsolutePath.make(root),
              exclude: [
                AbsolutePath.make(subagentsDir(root)),
                AbsolutePath.make(join(root, TRANSCRIPTS_DIRECTORY)),
              ],
            })
            .pipe(Effect.mapError((error) => new InternalError({ message: error.message })));
          return json(sessions);
        }).pipe(Effect.provide(agentTranscriptsLayer)),
      ),
  },

  "/api/changes/:id/harness-window": {
    POST: (req) =>
      withChange(req.params.id, (change) =>
        Effect.gen(function* () {
          const body = yield* bodyAs(req, OpenHarnessWindowSchema);
          const opened = yield* openHarnessWindow(change, body);
          // The answer is the change's windows, like every other create: the page applies it instead
          // of reading the list back, so there is no moment where it knows the change has nothing.
          const windows = yield* listWindows(changeOwner(change.id));
          return json({ ...opened, windows }, 201);
        }),
      ),
  },
});
