import { Effect, Option, Result, Schema } from "effect";
import {
  Cache,
  Settings,
  Shell,
  Workspace,
  held,
  invalidate,
  revalidate,
  swr,
} from "@corvi/contracts/capabilities";
import { cliJson, shSoft } from "@corvi/shell/cli";
import { azFor, azForNow, azJson, type Az, type AzFailure } from "./azure.ts";
import { deploySettings, type DeploySettings } from "./deploySettings.ts";
import {
  buildUrl,
  expectedDuration,
  pipelineSource,
  runFields,
  versionOf,
  type Definition,
} from "./pipelines.ts";
import { autoDeployedApp, orderedByVersion } from "@corvi/contracts/integrations/azure-devops";
import { ago } from "@corvi/contracts/display";
import { BadRequestError, ConflictError, NotFoundError } from "@corvi/contracts/errors";
import { repositoryBranches } from "@corvi/github/client";
// The wire vocabulary is shared with the browser half; the types derive from the schemas there.
import type {
  BranchesResponse,
  Buildable,
  Deployed,
  DeployTarget,
  MainBuild,
  MainBuildResponse,
  Service,
  ServiceDeployments,
  ServicesResponse,
} from "@corvi/contracts/integrations/azure-devops";
export type {
  BranchesResponse,
  Buildable,
  Deployed,
  MainBuild,
  MainBuildResponse,
  Service,
  ServiceDeployments,
  ServicesResponse,
};

/**
 * What is deployed where.
 *
 * Not about a change: you deploy a service's build to an environment, and which change produced
 * that build is a separate question — often somebody else's. "What is on accept?" is asked
 * before a release and during an incident, when there is no change open to ask it from.
 *
 * Nothing is stored. A deploy run carries the version and the environment it was given
 * (`templateParameters`), so the last succeeded run per environment *is* the current state, and
 * Azure DevOps is the one keeping it. Our own record would only be a cache of that.
 *
 * Everything runs through the contract: `Workspace` for whose Azure DevOps this is, `Settings`
 * for the deployment conventions, `Shell` for `az`, `Cache` for the answers. The extension is
 * enabled per workspace, so a context without it never starts an `az` process: there is no
 * separate "this context has no pipelines" flag to check.
 */

export type Run = {
  id: number;
  buildNumber: string;
  status: string;
  result?: string | null;
  sourceBranch: string;
  startTime?: string | null;
  finishTime?: string | null;
  templateParameters?: Record<string, string> | null;
  definition?: { id?: number; name?: string };
};

/** `az pipelines runs list -o json` for deploy pipelines, which carry the parameters the run was
 * given. The rest of a run is the shared statement in `./pipelines.ts` — one CLI answer, read by
 * both halves. */
const RunsSchema = Schema.Array(
  Schema.Struct({
    ...runFields,
    templateParameters: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
  }),
);

type Capabilities = Shell | Workspace | Cache | Settings;

const NO_PROJECT = "no Azure DevOps project configured — run `az devops configure`";
const NO_ORGANIZATION = "no Azure DevOps organisation configured — run `az devops configure`";

/**
 * Refuse an answer for another Azure DevOps, or another deploy pipeline, than the page listed this
 * service from. What a row or the deploy dialog shows is what a deploy is chosen from, so every
 * read that supplies it is bound to the target the page will deploy to: a default that moved
 * between the list and a row read must not put one project's versions in front of a deploy to
 * another.
 */
const sameTarget = (
  az: Az,
  pipeline: Definition | undefined,
  expected: DeployTarget,
): Effect.Effect<void, ConflictError> => {
  if (az.organization !== expected.organization || az.project !== expected.project) {
    return Effect.fail(
      new ConflictError({
        message: `Azure DevOps is now ${az.organization ?? "?"} ${az.project ?? "?"}, not the ${expected.organization} ${expected.project} this page showed — reload the page`,
      }),
    );
  }
  if (pipeline?.id !== expected.pipelineId) {
    return Effect.fail(
      new ConflictError({
        message: `the deploy pipeline is ${pipeline === undefined ? "gone" : `${pipeline.name} (${pipeline.id})`} now, not the ${expected.pipelineId} this page showed — reload the page`,
      }),
    );
  }
  return Effect.void;
};

/** The pipelines key: the cached read and the live one share it. */
const pipelinesKey = (az: Az): string => `az:${az.key}:pipelines`;

/** How long the pipeline list is trusted. Pipelines are added about never. */
const PIPELINES_TTL = 5 * 60_000;

/** `az pipelines list`, asked now. A failed call fails, so no cache takes it for an empty project. */
const readPipelines = (az: Az): Effect.Effect<readonly Definition[], AzFailure, Shell | Workspace> =>
  azJson(
    ["az", "pipelines", "list", ...az.args, "-o", "json"],
    Schema.Array(Schema.Struct({ id: Schema.Number, name: Schema.String, path: Schema.String })),
    [] as Definition[],
  );

/** Every pipeline in the project, which is how the deploy ones are found at all. Rarely changes;
 * shared with anything else that asks. A failed refresh keeps the last good list; with none
 * cached, the failure is the answer. */
const allPipelines = (az: Az): Effect.Effect<readonly Definition[], AzFailure, Capabilities> =>
  swr(pipelinesKey(az), PIPELINES_TTL, readPipelines(az));

/** The pipeline list read now and made the cached answer, for a page that was just opened or
 * refreshed: a pipeline added a minute ago should be on it, and a list the cache holds must not
 * hide that `az` cannot be reached right now. A failed read fails and leaves the cache alone. */
const rereadPipelines = (az: Az): Effect.Effect<readonly Definition[], AzFailure, Capabilities> =>
  revalidate(pipelinesKey(az), readPipelines(az));

/** One pipeline's runs key, deploy or build: the reads, the live re-reads and the invalidation
 * after a deploy all go through it, so they cannot drift apart. */
const runsKey = (az: Az, pipelineId: number): string => `az:${az.key}:deploys:${pipelineId}`;

/** How long a pipeline's runs are trusted. A deploy you just triggered should appear on the next
 * look, and anything that is deploying is read again on every poll regardless. */
const RUNS_TTL = 15_000;

/** One question about runs, as the cache knows it: its key, and the CLI call that answers it now
 * — failing when the CLI could not answer, or answered something unreadable, which is unavailable,
 * a different thing from "no runs". The cached read and the live re-read both go through one, so
 * they cannot drift apart. */
type RunsQuery = {
  readonly key: string;
  readonly read: Effect.Effect<readonly Run[], AzFailure, Shell | Workspace>;
};

const readRunsList = (args: readonly string[]): Effect.Effect<readonly Run[], AzFailure, Shell | Workspace> =>
  azJson(["az", "pipelines", "runs", "list", ...args, "-o", "json"], RunsSchema, [] as Run[]);

/** One pipeline's recent runs, any branch and any outcome. */
const pipelineRuns = (az: Az, pipelineId: number): RunsQuery => ({
  key: runsKey(az, pipelineId),
  read: readRunsList(["--pipeline-ids", String(pipelineId), "--top", "50", ...az.args]),
});

/** A build pipeline's newest successful runs on one branch. Asked of Azure rather than filtered
 * out of {@link pipelineRuns}: a busy week of pull-request builds pushes the last main build out
 * of any window of recent runs. A few rather than one, because a build that printed no version
 * has nothing to compare. */
const succeededRunsOn = (az: Az, pipelineId: number, branch: string): RunsQuery => ({
  key: `az:${az.key}:succeeded:${pipelineId}:${branch}`,
  read: readRunsList([
    "--pipeline-ids",
    String(pipelineId),
    "--branch",
    `refs/heads/${branch}`,
    "--status",
    "completed",
    "--result",
    "succeeded",
    "--top",
    "3",
    ...az.args,
  ]),
});

/** Runs, served from the cache while it has them. A failed read is not cached: it keeps the last
 * good answer, and with none the failure is the answer — "unavailable", which the row says, rather
 * than "never deployed". */
const runsOf = (query: RunsQuery): Effect.Effect<readonly Run[], AzFailure, Capabilities> =>
  swr(query.key, RUNS_TTL, query.read);

/** Read runs now and make that the cached answer. A failed read leaves the cache alone and
 * answers with what it holds, so one bad CLI call cannot turn a deploying environment into "never
 * deployed", and cannot hide a finished deploy behind that answer for a ttl. With nothing held, the
 * failure is the answer — without asking the CLI a second time, and without registering anything
 * a concurrent poll could join. */
const rereadRuns = (query: RunsQuery): Effect.Effect<readonly Run[], AzFailure, Capabilities> =>
  liveRuns(query).pipe(
    Effect.catch((failed) =>
      Effect.flatMap(held<readonly Run[]>(query.key), (last) =>
        Option.match(last, { onNone: () => Effect.fail(failed), onSome: Effect.succeed }),
      ),
    ),
  );

/** Runs read now, and made the cached answer when the read succeeded; a failure when the CLI could
 * not answer, with the cache left alone. For a caller that must not fall back to what the cache
 * holds — the deploy gate decides on it. */
const liveRuns = (query: RunsQuery): Effect.Effect<readonly Run[], AzFailure, Capabilities> =>
  revalidate(query.key, query.read);

/** Runs: live when the caller is about to act on the answer (`refresh`), from the cache
 * otherwise. */
const runsNow = (
  query: RunsQuery,
  refresh: boolean,
): Effect.Effect<readonly Run[], AzFailure, Capabilities> => (refresh ? rereadRuns(query) : runsOf(query));

/** `build-example-service` → `deploy-example-service`, and the service name in between. */
export const serviceName = (deployPipeline: string, settings: DeploySettings): string => {
  const [, deploy] = settings.pipeline;
  return deployPipeline.startsWith(deploy) ? deployPipeline.slice(deploy.length) : deployPipeline;
};

const buildPipelineName = (service: string, settings: DeploySettings): string =>
  `${settings.pipeline[0]}${service}`;

/**
 * Which parameter of a deploy run is the version.
 *
 * The parameter is not called the same thing everywhere — these pipelines use `dockerTag`, the
 * one that deploys the app uses `imageTag` — so the configured name is tried first and, failing
 * that, the only parameter that is not the environment. A deploy run takes the environment and
 * the thing to deploy; when those are the only two, which is which is not a guess. `undefined`
 * means the run does not say: no version parameter, and not exactly one other either.
 */
function versionKeyIn(
  parameters: Record<string, string> | null | undefined,
  settings: DeploySettings,
): string | undefined {
  const { versionParameter, environmentParameter } = settings;
  const params = parameters ?? {};
  if (params[versionParameter]) return versionParameter;
  const others = Object.keys(params).filter((key) => key !== environmentParameter);
  return others.length === 1 ? others[0] : undefined;
}

/**
 * The version a deploy run was given: {@link versionKeyIn}'s answer, read out of the parameters.
 */
export function versionIn(
  parameters: Record<string, string> | null | undefined,
  settings: DeploySettings,
): string | undefined {
  const key = versionKeyIn(parameters, settings);
  return key === undefined ? undefined : parameters?.[key];
}

/**
 * What one environment of one service holds: the newest run that was given that environment.
 *
 * The newest run wins even when it failed or is still going, because that is the truth about the
 * environment — a failed deploy is news, and hiding it behind the last success would say the
 * environment is fine when somebody is looking at a red pipeline.
 */
export function latestFor(
  runs: readonly Run[],
  environment: string,
  settings: DeploySettings,
  az: Az,
): Deployed {
  const { environmentParameter } = settings;
  const mine = runs
    .filter((r) => (r.templateParameters ?? {})[environmentParameter] === environment)
    .sort((a, b) => b.id - a.id);

  const newest = mine[0];
  if (!newest) return { environment, state: "none", detail: "never deployed" };

  const version = versionIn(newest.templateParameters, settings);
  const running = newest.status !== "completed";
  const failed = !running && newest.result !== "succeeded";
  // A failed deploy leaves the previous version running, so say which one that is.
  const holding = failed ? mine.find((r) => r.result === "succeeded") : undefined;

  return {
    environment,
    version: failed ? versionIn(holding?.templateParameters, settings) : version,
    at: running ? (newest.startTime ?? undefined) : (newest.finishTime ?? undefined),
    state: running ? "pending" : failed ? "error" : "ok",
    detail: running
      ? `deploying ${version ?? "?"}`
      : failed
        ? `${version ?? "?"} failed ${ago(newest.finishTime)}`
        : ago(newest.finishTime),
    url: buildUrl(newest.id, az),
  };
}

/** Every service that has a deploy pipeline, and the environment columns: the table's rows and
 * columns, and nothing about what they hold — each row reads that for itself
 * ({@link serviceDeployments}), so one slow pipeline cannot hold up the table. The workspace
 * arrives through the `Workspace` capability — the dispatcher provides it from the request's
 * `workspace` parameter.
 *
 * `refresh` is the page opening or its Refresh control: the pipeline list is read live, and a
 * failed read is said as `error` rather than covered by the list the cache holds. The page's
 * polls read it from the cache. */
export const serviceList = (refresh: boolean): Effect.Effect<ServicesResponse, never, Capabilities> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const settings = yield* deploySettings();
    const { environments } = settings;
    if (!az.project) {
      return { services: [], environments, error: az.unresolved ?? NO_PROJECT };
    }
    // Every row read and every deploy names the organisation the page was read from, so a page
    // that cannot name one says so once, here, rather than as an error on every row.
    if (!az.organization) {
      return { services: [], environments, error: az.unresolved ?? NO_ORGANIZATION };
    }
    const { organization, project } = az;

    const listed = yield* Effect.result(refresh ? rereadPipelines(az) : allPipelines(az));
    if (Result.isFailure(listed)) return { services: [], environments, error: listed.failure.message };
    const pipelines = listed.success;
    if (pipelines.length === 0) {
      return { services: [], environments, error: `no pipelines in ${az.project}` };
    }

    const byName = new Map(pipelines.map((p) => [p.name, p]));
    const services = deployPipelinesIn(pipelines, settings).map((pipeline): Service => {
      const name = serviceName(pipeline.name, settings);
      const build = byName.get(buildPipelineName(name, settings));
      return {
        name,
        pipeline: { id: pipeline.id, name: pipeline.name },
        ...(build === undefined ? {} : { build: { id: build.id, name: build.name } }),
      };
    });
    return { services, environments, target: { organization, project } };
  });

/** What each environment of one service holds. `latestFor` stays the only judge of that.
 *
 * `refresh` is the page's Refresh control, and it means "read the deploys now": the deploy
 * pipeline's runs are read live, and only replace the cached answer when the read succeeded.
 * Without it, the row comes from the cache as usual and is read again only when something is
 * moving — an environment that is deploying is the one state that must not be up to a cache
 * lifetime old. Duration estimates are facts about pipelines, so they stay cached either way. */
export const serviceDeployments = (
  service: string,
  refresh: boolean,
  expected: DeployTarget,
): Effect.Effect<ServiceDeployments, NotFoundError | ConflictError | AzFailure, Capabilities> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const pipelines = yield* allPipelines(az);
    const settings = yield* deploySettings();
    const pipeline = deployPipelineIn(pipelines, settings, service);
    if (!pipeline) return yield* new NotFoundError({ message: `no deploy pipeline for ${service}` });
    yield* sameTarget(az, pipeline, expected);

    const query = pipelineRuns(az, pipeline.id);
    const environmentsIn = (runs: readonly Run[]): Deployed[] =>
      settings.environments.map((e) => latestFor(runs, e, settings, az));
    const deploying = (environments: Deployed[]): boolean => environments.some((e) => e.state === "pending");

    /** A deploying environment says how long this pipeline usually takes, for the page's bar. A
     * settled one says nothing: there is no bar to draw. */
    const withPendingDuration = (
      environments: Deployed[],
    ): Effect.Effect<ServiceDeployments, never, Capabilities> =>
      Effect.gen(function* () {
        if (!deploying(environments)) return { environments };
        const expectedMs = yield* expectedDuration(az, pipeline.id);
        return expectedMs === undefined
          ? { environments }
          : { environments: environments.map((e) => (e.state === "pending" ? { ...e, expectedMs } : e)) };
      });

    // The button that decides reads the deploy pipeline live. A poll builds the row from the
    // cache and reads again only when something is deploying, which is the one state that must
    // not be a ttl old. Neither touches a settled pipeline's runs.
    if (refresh) return yield* withPendingDuration(environmentsIn(yield* rereadRuns(query)));
    const cached = environmentsIn(yield* runsOf(query));
    if (!deploying(cached)) return { environments: cached };
    return yield* withPendingDuration(environmentsIn(yield* rereadRuns(query)));
  });

/** How many recent successful builds an unrecognised version is looked for among: the same five
 * the deploy dialog offers, so the dialog and the label read the same logs. */
const RECENT_BUILDS = 5;

/** The versions the newest successful runs printed, newest first, skipping a run that printed
 * none. A finished run's logs never change, so each is read once and kept by `versionOf`. */
const succeededVersions = (
  runs: readonly Run[],
  az: Az,
  howMany: number,
): Effect.Effect<{ run: Run; version: string }[], never, Capabilities> =>
  Effect.gen(function* () {
    const succeeded = runs
      .filter((r) => r.status === "completed" && r.result === "succeeded")
      .sort((a, b) => b.id - a.id)
      .slice(0, howMany);
    const versions = yield* Effect.all(
      succeeded.map((run) => Effect.map(versionOf(run, az), (version) => ({ run, version }))),
      // Unbounded on purpose: one version lookup per successful build, all independent.
      { concurrency: "unbounded" },
    );
    return versions.filter((v): v is { run: Run; version: string } => Boolean(v.version));
  });

/**
 * The newest successful build of a service on its build pipeline's default branch, for the page's
 * "New" label (`comparedWithMain` decides it, in the browser, against what each environment holds).
 *
 * The default branch is the one Azure DevOps records for the build pipeline, not an assumed
 * `main`. `*-app` services have no build pipeline to ask, so they have nothing newer to offer.
 * The version is read from the build's logs, as everywhere else; when an environment holds a
 * version that cannot be ordered against it by the versions alone, the recent builds' versions
 * come along too, so that version can be placed by which run built it.
 *
 * `refresh` reads the runs live, as the page's Refresh control does for the deployments.
 */
export const mainBuild = (
  service: string,
  refresh: boolean,
  expected: DeployTarget,
): Effect.Effect<MainBuildResponse, ConflictError | AzFailure, Capabilities> =>
  Effect.gen(function* () {
    const nothing: MainBuildResponse = { known: [] };
    if (autoDeployedApp(service)) return nothing;
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const project = az.project;
    const pipelines = yield* allPipelines(az);
    const settings = yield* deploySettings();
    yield* sameTarget(az, deployPipelineIn(pipelines, settings, service), expected);
    const build = pipelines.find((p) => p.name === buildPipelineName(service, settings));
    if (!build || !project) return nothing;

    const { defaultBranch } = yield* pipelineSource(az, build.id);
    if (defaultBranch === undefined) return nothing;
    const onMain = yield* runsNow(succeededRunsOn(az, build.id, defaultBranch), refresh);
    // Newest first, one at a time: the newest build has almost always printed its version, and an
    // older one's logs are not worth reading before it has been seen not to.
    let found: { run: Run; version: string } | undefined;
    for (const run of [...onMain].sort((a, b) => b.id - a.id)) {
      const version = yield* versionOf(run, az);
      if (version) {
        found = { run, version };
        break;
      }
    }
    if (!found) return nothing;

    const url = buildUrl(found.run.id, az);
    const newest: MainBuild = {
      runId: found.run.id,
      version: found.version,
      branch: defaultBranch,
      ...(found.run.finishTime ? { finishedAt: found.run.finishTime } : {}),
      ...(url === undefined ? {} : { url }),
    };
    // What the environments hold, from the deploy runs the row has just read (cached): only a
    // version the versions alone cannot order against main's is a reason to read more logs.
    const deploy = deployPipelineIn(pipelines, settings, service);
    const deployRuns = deploy ? yield* runsOf(pipelineRuns(az, deploy.id)) : [];
    const unordered = settings.environments
      .map((e) => latestFor(deployRuns, e, settings, az).version)
      .some(
        (version) =>
          version !== undefined && version !== newest.version && !orderedByVersion(version, newest.version),
      );
    if (!unordered) return { newest, known: [] };

    const recent = yield* succeededVersions(
      yield* runsNow(pipelineRuns(az, build.id), refresh),
      az,
      RECENT_BUILDS,
    );
    return { newest, known: recent.map(({ run, version }) => ({ runId: run.id, version })) };
  });

/** Recent successful builds of a service, with the version each produced.
 *
 * The version is scraped from the build's own logs — Azure records it nowhere else — which is
 * the same lookup the azure-devops card makes, cached per run since a finished build's logs
 * never change. Five is enough: deploying something older than that is a rollback, and a
 * rollback should be deliberate enough to type.
 *
 * `*-app` services are the exception: they have no build pipeline to scrape, only a deploy
 * pipeline that builds and deploys straight to the first environment. What it deployed there is
 * read from that run's own parameters instead — the same place `latestFor` reads it from — so
 * promoting one never depends on a log line existing.
 *
 * `refresh` is the dialog opening: the runs that say what this service built, and where those
 * builds already are, are read live. The pipeline list, the duration estimate and the per-run
 * log lookups are not re-read — the first is a fact about pipelines, and a finished run's logs
 * never change.
 */
export const versionsFor = (
  service: string,
  refresh: boolean,
  expected: DeployTarget,
  howMany = RECENT_BUILDS,
): Effect.Effect<Buildable[], ConflictError | AzFailure, Capabilities> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const project = az.project;
    const pipelines = yield* allPipelines(az);
    const settings = yield* deploySettings();
    const deploy = deployPipelineIn(pipelines, settings, service);
    yield* sameTarget(az, deploy, expected);

    if (autoDeployedApp(service)) {
      if (!deploy) return [];
      const runs = yield* runsNow(pipelineRuns(az, deploy.id), refresh);
      const [accept] = settings.environments;
      const stillDeploying = runs.some(
        (r) =>
          r.status !== "completed" && (r.templateParameters ?? {})[settings.environmentParameter] === accept,
      );
      const expectedMs = stillDeploying ? yield* expectedDuration(az, deploy.id) : undefined;
      return acceptedVersions(runs, az, settings, expectedMs, howMany);
    }

    const build = pipelines.find((p) => p.name === buildPipelineName(service, settings));
    if (!build || !project) return [];

    // Both answers are about runs: what was built, and where each version already is.
    const [runs, deployRuns] = yield* Effect.all([
      runsNow(pipelineRuns(az, build.id), refresh),
      deploy ? runsNow(pipelineRuns(az, deploy.id), refresh) : Effect.succeed([] as Run[]),
    ]);

    // In flight right now: not deployable — nothing has printed a version yet — but dropping them
    // from the list would make a build you are waiting on look like it never started.
    const building = runs.filter((r) => r.status !== "completed").sort((a, b) => b.id - a.id);
    const expectedMs = building.length ? yield* expectedDuration(az, build.id) : undefined;
    const inProgress: Buildable[] = building.map((run) => ({
      runId: run.id,
      buildNumber: run.buildNumber,
      branch: branchOf(run.sourceBranch),
      url: buildUrl(run.id, az),
      deployedTo: [],
      running: true,
      startedAt: run.startTime ?? undefined,
      expectedMs,
    }));

    const finished: Buildable[] = (yield* succeededVersions(runs, az, howMany)).map(({ run, version }) => ({
      runId: run.id,
      buildNumber: run.buildNumber,
      version,
      branch: branchOf(run.sourceBranch),
      finishedAt: run.finishTime ?? undefined,
      url: buildUrl(run.id, az),
      // Where it already is: deploying what is already there is usually a mistake, and saying so
      // costs nothing.
      deployedTo: settings.environments.filter(
        (e) => latestFor(deployRuns, e, settings, az).version === version,
      ),
    }));

    return [...inProgress, ...finished];
  });

/**
 * `*-app` version history, read from the deploy pipeline's own runs to the first environment
 * rather than from build logs — see {@link versionsFor}.
 *
 * A run still deploying counts too, and with a real version rather than a placeholder: unlike a
 * build, a deploy run is given its version as a parameter before it starts, so there is nothing
 * to wait for. It still cannot be promoted anywhere until it succeeds, which its own state says.
 */
export function acceptedVersions(
  runs: readonly Run[],
  az: Az,
  settings: DeploySettings,
  expectedMs: number | undefined,
  howMany: number,
): Buildable[] {
  const { environments, environmentParameter } = settings;
  const [accept] = environments;
  const mine = runs
    .filter((r) => (r.templateParameters ?? {})[environmentParameter] === accept)
    .sort((a, b) => b.id - a.id);

  const seen = new Set<string>();
  const entries: Buildable[] = [];
  for (const run of mine) {
    const version = versionIn(run.templateParameters, settings);
    if (!version || seen.has(version)) continue;
    seen.add(version);
    const running = run.status !== "completed";
    entries.push({
      runId: run.id,
      buildNumber: run.buildNumber,
      version,
      branch: branchOf(run.sourceBranch),
      finishedAt: run.finishTime ?? undefined,
      url: buildUrl(run.id, az),
      // The one environment this lookup ever sees is the one it just filtered to, so "deployed
      // to accept" is true by construction for anything found here at all.
      deployedTo: [accept!],
      running,
      startedAt: running ? (run.startTime ?? undefined) : undefined,
      expectedMs: running ? expectedMs : undefined,
    });
    if (entries.length >= howMany) break;
  }
  return entries;
}

/** What a build was built from, said the way you would say it: a branch by name, a pull request
 * by number. `refs/pull/169/merge` is a real answer to "which branch" and a useless one. */
// Pure and synchronous: nothing for an Effect to wrap.
export const branchOf = (ref: string | undefined): string => {
  const pull = /^refs\/pull\/(\d+)\//.exec(ref ?? "");
  if (pull) return `PR #${pull[1]}`;
  return (ref ?? "").replace(/^refs\/heads\//, "");
};

// Pure and synchronous: nothing for an Effect to wrap.
export const deployPipelineName = (service: string, settings: DeploySettings): string =>
  `${settings.pipeline[1]}${service}`;

/** The project's deploy pipelines, in name order: the rows of the deployments page. */
export function deployPipelinesIn(pipelines: readonly Definition[], settings: DeploySettings): Definition[] {
  const [, deployPrefix] = settings.pipeline;
  return pipelines
    .filter((p) => p.name.startsWith(deployPrefix))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One service's deploy pipeline, when the project has one by the expected name. */
export function deployPipelineIn(
  pipelines: readonly Definition[],
  settings: DeploySettings,
  service: string,
): Definition | undefined {
  return pipelines.find((p) => p.name === deployPipelineName(service, settings));
}

/** The parameter this pipeline calls the version, learnt from what it was given last time. */
function versionParameterOf(runs: readonly Run[], settings: DeploySettings): string {
  for (const run of runs) {
    const key = versionKeyIn(run.templateParameters, settings);
    if (key !== undefined) return key;
  }
  return settings.versionParameter;
}

// Pure and synchronous: nothing for an Effect to wrap.

/**
 * The branches a service's deploy pipeline can be run from, and the one it runs on by default.
 *
 * A deploy pipeline defines itself in a repository of its own — a project's deploy YAML often all
 * lives in one — so the list is that repository's, read from GitHub: `az repos ref list` only knows
 * Azure Repos. Nothing here throws: the dialog asking for the list is still usable without it, so
 * every failure answers `error` and the dialog takes a typed branch instead of a choice.
 */
export const pipelineBranches = (
  service: string,
  expected: DeployTarget,
): Effect.Effect<BranchesResponse, ConflictError, Capabilities> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const listed = yield* Effect.result(allPipelines(az));
    if (Result.isFailure(listed)) return { branches: [], error: listed.failure.message };
    const pipelines = listed.success;
    const settings = yield* deploySettings();
    const pipeline = deployPipelineIn(pipelines, settings, service);
    if (!pipeline) return { branches: [] };
    yield* sameTarget(az, pipeline, expected);

    const source = yield* pipelineSource(az, pipeline.id);
    const { defaultBranch } = source;
    const withDefault = (branches: string[], error?: string): BranchesResponse => ({
      branches,
      ...(defaultBranch === undefined ? {} : { default: defaultBranch }),
      ...(error === undefined ? {} : { error }),
    });

    if (!source.repository) {
      return withDefault([], source.error ?? `${pipeline.name} has no repository to read branches from`);
    }
    return yield* repositoryBranches(source.repository).pipe(
      Effect.map((branches) => withDefault(branches)),
      // The vendor's own sentence — a rate limit, no access to this repository — is what makes the
      // typed alternative make sense to whoever reads it.
      Effect.catch((failed: { message: string }) => Effect.succeed(withDefault([], failed.message))),
    );
  });

/**
 * Trigger a deploy. The one irreversible thing on this page.
 *
 * A later environment is only deployed to when the one before it already holds that exact
 * version and its run succeeded. That is why it is a step at all: production gets what
 * acceptance proved, not what somebody hoped.
 *
 * `pipelineBranch` runs the pipeline's definition from that ref instead of its default one, for a
 * pipeline update or a temporary parameter change that is not on the default branch. It changes
 * nothing about the gate above: what is deployed where is about the version, not about which YAML
 * deployed it. Empty and whitespace mean the default, which is the same thing as not passing it.
 */
export const deploy = (
  service: string,
  version: string,
  environment: string,
  pipelineBranch: string | undefined,
  expected: DeployTarget,
): Effect.Effect<{ runId: number; url?: string }, BadRequestError | ConflictError, Capabilities> =>
  Effect.gen(function* () {
    const settings = yield* deploySettings();
    const { environments, environmentParameter } = settings;
    if (!environments.includes(environment)) {
      return yield* new BadRequestError({ message: `unknown environment: ${environment}` });
    }
    const workspace = yield* Workspace;
    // Which project this goes to is part of the decision: read now, not from the cache.
    const az = yield* azForNow(workspace);
    // Anything left to a CLI default that could not be read is refused: the CLI would otherwise
    // pick the organisation itself.
    if (az.unresolved !== undefined) return yield* new BadRequestError({ message: az.unresolved });
    if (!az.project) return yield* new BadRequestError({ message: NO_PROJECT });
    // The gate decides on what Azure DevOps says now, never on the cache: a cached acceptance run
    // may since have been replaced by another version. A read that fails refuses the deploy.
    const pipelines = yield* rereadPipelines(az).pipe(
      Effect.mapError((failed) => new BadRequestError({ message: failed.message })),
    );
    const pipeline = deployPipelineIn(pipelines, settings, service);
    if (!pipeline) {
      return yield* new BadRequestError({ message: `no deploy pipeline for ${service}` });
    }
    // The page offered this deploy for the Azure DevOps and the pipeline it was reading; one that
    // has changed since is not where the user meant to deploy.
    yield* sameTarget(az, pipeline, expected);

    const runs = yield* liveRuns(pipelineRuns(az, pipeline.id)).pipe(
      Effect.mapError(
        (failed) =>
          new BadRequestError({
            message: `${service}: could not read what ${pipeline.name} deployed where, so nothing was deployed — ${failed.message}`,
          }),
      ),
    );
    const branch = pipelineBranch?.trim() || undefined;
    const index = environments.indexOf(environment);
    if (index > 0) {
      const previous = environments[index - 1]!;
      const holds = latestFor(runs, previous, settings, az);
      if (holds.version !== version || holds.state !== "ok") {
        return yield* new BadRequestError({
          message: `${service}: ${version} is not on ${previous} (${holds.version ?? "nothing"} is, ${holds.detail}) — deploy it there first`,
        });
      }
    }

    const started = yield* shSoft([
      "az",
      "pipelines",
      "run",
      "--id",
      String(pipeline.id),
      // A bare `main`, a `refs/heads/main` and a `refs/tags/x` are all what the CLI takes; the
      // dialog's own list is branches only, and a typed one is passed exactly as typed.
      ...(branch === undefined ? [] : ["--branch", branch]),
      "--parameters",
      `${versionParameterOf(runs, settings)}=${version}`,
      `${environmentParameter}=${environment}`,
      ...az.args,
      "-o",
      "json",
    ]);
    if (started.code !== 0) {
      return yield* new BadRequestError({
        message: started.stderr || started.stdout || "az pipelines run failed",
      });
    }

    const run = yield* cliJson(
      Schema.Struct({ id: Schema.optional(Schema.Number) }),
      {} as { id?: number },
    )(started.stdout);
    if (!run.id) {
      return yield* new BadRequestError({
        message: `could not read the run id from: ${started.stdout.slice(0, 200)}`,
      });
    }
    // The page asks Azure again on its next tick; forget what we knew a moment ago.
    yield* invalidate(runsKey(az, pipeline.id));
    return { runId: run.id, url: buildUrl(run.id, az) };
  });
