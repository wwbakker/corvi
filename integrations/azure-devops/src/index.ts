import { Effect, Result, Schema } from "effect";
import { baseName } from "@corvi/contracts/paths";
import { worstItem } from "@corvi/contracts/display";
import type { ChangeWireDto as Change } from "@corvi/contracts/api";
import type { WidgetItemDto as WidgetItem, WidgetStateDto as WidgetState } from "@corvi/contracts/api";
import { Cache, Changes, GitFacts, Settings, Shell, Workspace } from "@corvi/contracts/capabilities";
import type { IncludedIntegration } from "@corvi/contracts/integration";
import type { SummaryContribution, SummaryContributor } from "@corvi/contracts/integration";
import { BadRequestError } from "@corvi/contracts/errors";
import { bodyAs } from "@corvi/contracts/body";
import { DeployTargetSchema, type DeployTarget } from "@corvi/contracts/integrations/azure-devops";
import {
  serviceList,
  serviceDeployments,
  mainBuild,
  versionsFor,
  deploy,
  pipelineBranches,
} from "./server.ts";
import { prNumberOf } from "@corvi/github/client";
import { activeRuns } from "./pipelines.ts";
import { pipelineItems } from "./widget.ts";
import { AZURE_ENV } from "./env.ts";
import { DEPLOY_ENVIRONMENTS_ENV } from "./deploySettings.ts";

/**
 * The azure-devops extension: pipelines and deployments, from the one vendor.
 *
 * It contributes a card (one row per pipeline of each repository, with its runs as children),
 * a page (the sidebar's Azure DevOps entry, rendered by its client half) and the routes the
 * page fetches from, under its own namespace. The implementation it wires up — every `az`
 * call, the cache, the promotion guard — lives beside it (./pipelines.ts for the per-change
 * facts, ./server.ts for the deployments page, ./azure.ts for which Azure DevOps is meant);
 * this module only describes it.
 */

/** The deploy the page asks for: a version, an environment and the target the page read, all
 * required by the handler, and the pipeline version to run — a branch of the definition —
 * optional. */
const DeployBody = Schema.Union([
  Schema.Null,
  Schema.Struct({
    version: Schema.optional(Schema.String),
    environment: Schema.optional(Schema.String),
    branch: Schema.optional(Schema.String),
    target: Schema.optional(DeployTargetSchema),
  }),
]);

/** The target a row or the deploy dialog was listed from (`organization`, `project`,
 * `pipelineId`), which every read that supplies a deploy choice names: the answer is refused when
 * Azure DevOps now means another one. */
const expectedOf = (req: Request): Effect.Effect<DeployTarget, BadRequestError> => {
  const query = new URL(req.url).searchParams;
  const organization = query.get("organization");
  const project = query.get("project");
  const pipelineId = Number(query.get("pipelineId") ?? Number.NaN);
  return organization && project && Number.isInteger(pipelineId)
    ? Effect.succeed({ organization, project, pipelineId })
    : Effect.fail(new BadRequestError({ message: "organization, project and pipelineId required" }));
};

/** repository > pipelines > runs, as one collapsible tree per repository. Pipelines run on the
 * PR merge ref once a PR exists, so the pull request number is looked up first through the
 * shared cached query the GitHub card makes. */
const repoItem = (
  change: Change,
  repo: string,
): Effect.Effect<WidgetItem[], never, Shell | Workspace | Cache | Settings | GitFacts | Changes> =>
  Effect.gen(function* () {
    const number = yield* prNumberOf(change, repo);
    const { items } = yield* pipelineItems(change, repo, number);
    if (items.length === 0) return [];
    return [
      {
        label: baseName(repo),
        state: worstItem(items),
        children: items,
      },
    ];
  });

/**
 * The facts the change's overview card shows beyond its terminals: how many pipelines are in
 * flight, per repository in parallel. The pull request number comes from the same cached lookup
 * the card makes. A repository's vendor being down is the contributor's own failure, which the
 * host swallows: the card loses the facts, not the request.
 */
const summaryContribution = (
  change: Change,
): Effect.Effect<SummaryContribution, unknown, Shell | Workspace | Cache | Settings | GitFacts | Changes> =>
  Effect.gen(function* () {
    // Every repository settles before a failure is raised: failing fast would interrupt a sibling's
    // read that is filling the shared cache for everyone else.
    const perRepo = yield* Effect.forEach(
      change.checkouts ?? [],
      ({ path: repo }) =>
        Effect.result(
          Effect.gen(function* () {
            const number = yield* prNumberOf(change, repo);
            return yield* activeRuns(change, repo, number);
          }),
        ),
      { concurrency: "unbounded" },
    );
    let pipelines = 0;
    for (const counted of perRepo) {
      if (Result.isFailure(counted)) return yield* Effect.fail(counted.failure);
      pipelines += counted.success;
    }
    return {
      facts: [
        {
          id: "pipelines",
          label:
            pipelines > 0 ? `${pipelines} pipeline${pipelines === 1 ? "" : "s"} active` : "pipelines idle",
          state: pipelines > 0 ? "pending" : "none",
        },
      ],
      // A pipeline in flight is a build running, whatever the pull request's checks say about
      // the last one.
      state: pipelines > 0 ? ("pending" as WidgetState) : undefined,
    };
  });

/** The overview contributor: the pipelines in flight, as the card says them. */
export const azureDevopsSummaryContributor: SummaryContributor = {
  facts: summaryContribution,
};

export default {
  name: "azure-devops",
  title: "Azure DevOps",

  cards: [
    {
      title: "Azure DevOps",
      repoStatus: (change, repo) => repoItem(change, repo),
    },
  ],

  // The page URL is the id: /azure-devops — the id is client-side view
  // state, not a server route.
  pages: [{ id: "azure-devops", title: "Azure DevOps" }],

  // Every setting this extension declares, at both scopes: the global level and each
  // workspace's overrides of it, stored under `extensionSettings.azure-devops` — the chain
  // azure.ts and deploySettings.ts read. Organisation and project fall through to
  // `az devops configure` when nothing sets them; the deployment conventions (pipeline,
  // versionParameter, environmentParameter, environments) are read back by ./deploySettings.ts.
  // An environment variable keeps beating the page: the field shows locked when CORVI_AZURE_* is
  // set.
  settings: [
    {
      key: "organization",
      label: "Organisation",
      placeholder: "whatever az devops configure holds",
      env: AZURE_ENV.organization,
    },
    {
      key: "project",
      label: "Project",
      placeholder: "whatever az devops configure holds",
      env: AZURE_ENV.project,
    },
    {
      key: "pipeline",
      label: "How a build pipeline is named, and its deploy twin",
      hint: "Two names in order: build-example-api deploys through deploy-example-api.",
      list: true,
    },
    {
      key: "versionParameter",
      label: "Version parameter",
      hint: "Learnt per pipeline when this name does not fit: a pipeline with one other parameter is telling you which it is.",
    },
    { key: "environmentParameter", label: "Environment parameter" },
    {
      key: "environments",
      label: "Environments",
      hint: "In the order they are deployed to, which is the order the page shows them and the order promotion follows.",
      list: true,
      env: DEPLOY_ENVIRONMENTS_ENV,
    },
  ],

  routes: [
    {
      // The workspace arrives through the `Workspace` capability: the dispatcher provides it
      // from the request's `workspace` parameter, so the handlers name no workspace themselves.
      method: "GET",
      path: "/services",
      // The rows and columns only: each row reads what its environments hold on its own.
      // `refresh=1` is the page opening or its Refresh control: read the pipeline list now.
      handler: (req) => Effect.map(serviceList(new URL(req.url).searchParams.has("refresh")), Response.json),
    },
    {
      // What each environment of one service holds.
      method: "GET",
      path: "/services/:service/deployments",
      // `refresh=1` is the page's Refresh control: read the deploys now instead of as cached.
      handler: (req, params) =>
        Effect.gen(function* () {
          const expected = yield* expectedOf(req);
          const refresh = new URL(req.url).searchParams.has("refresh");
          return Response.json(yield* serviceDeployments(params.service!, refresh, expected));
        }),
    },
    {
      // The newest build on the build pipeline's default branch, for the page's "New" label.
      method: "GET",
      path: "/services/:service/main-build",
      // `refresh=1` is the page's Refresh control, as for the deployments.
      handler: (req, params) =>
        Effect.gen(function* () {
          const expected = yield* expectedOf(req);
          const refresh = new URL(req.url).searchParams.has("refresh");
          return Response.json(yield* mainBuild(params.service!, refresh, expected));
        }),
    },
    {
      // The versions a service has built and could be given, newest first.
      method: "GET",
      path: "/services/:service/versions",
      // `refresh=1` is the dialog opening: it is about to act on the answer.
      handler: (req, params) =>
        Effect.gen(function* () {
          const expected = yield* expectedOf(req);
          const refresh = new URL(req.url).searchParams.has("refresh");
          return Response.json(yield* versionsFor(params.service!, refresh, expected));
        }),
    },
    {
      // The branches a service's deploy pipeline can be run from, and its default one. Asked when
      // the dialog's Change is pressed, not when it opens: the fields it fills are optional.
      method: "GET",
      path: "/services/:service/pipeline-branches",
      handler: (req, params) =>
        Effect.gen(function* () {
          const expected = yield* expectedOf(req);
          return Response.json(yield* pipelineBranches(params.service!, expected));
        }),
    },
    {
      // The one irreversible thing on that page: start a deploy. The promotion guard — a later
      // environment gets a version only when the one before it holds it and succeeded — is the
      // implementation's own, and stays there.
      method: "POST",
      path: "/services/:service/deploy",
      handler: (req, params) =>
        Effect.gen(function* () {
          // A JSON body may be null or a primitive, not only an object: "no version or
          // environment to read" is the caller's mistake, whichever shape it arrived in.
          const body = yield* bodyAs(req, DeployBody);
          if (!body?.version || !body.environment || !body.target) {
            return yield* new BadRequestError({ message: "version, environment and target required" });
          }
          return Response.json(
            yield* deploy(
              params.service!,
              body.version,
              body.environment,
              body.branch?.trim() || undefined,
              body.target,
            ),
          );
        }),
    },
  ],
} satisfies IncludedIntegration;
