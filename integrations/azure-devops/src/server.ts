import { Effect, Schema } from "effect";
import type { WidgetStateDto as WidgetState } from "@corvi/contracts/api";
import { Cache, Settings, Shell, Workspace, invalidate, swr } from "@corvi/contracts/capabilities";
import { cliJson, shSoft } from "@corvi/shell/cli";
import { azFor, type Az } from "./azure.ts";
import { deploySettings, type DeploySettings } from "./deploySettings.ts";
import {
  buildUrl,
  expectedDuration,
  pipelineSource,
  runFields,
  versionOf,
  type Definition,
} from "./pipelines.ts";
import { autoDeployedApp } from "@corvi/contracts/integrations/azure-devops";
import { ago } from "@corvi/contracts/display";
import { BadRequestError } from "@corvi/contracts/errors";
import { repositoryBranches } from "@corvi/github/client";
// The wire vocabulary is shared with the browser half; the types derive from the schemas there.
import type {
  BranchesResponse,
  Buildable,
  Deployed,
  Service,
} from "@corvi/contracts/integrations/azure-devops";
export type { BranchesResponse, Buildable, Deployed, Service };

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

/** Every pipeline in the project, which is how the deploy ones are found at all. Rarely changes;
 * shared with anything else that asks. */
const allPipelines = (az: Az): Effect.Effect<Definition[], never, Capabilities> =>
  swr(
    `az:${az.key}:pipelines`,
    5 * 60_000,
    Effect.gen(function* () {
      const r = yield* shSoft(["az", "pipelines", "list", ...az.args, "-o", "json"]);
      return r.code === 0
        ? yield* cliJson(
            Schema.Array(Schema.Struct({ id: Schema.Number, name: Schema.String, path: Schema.String })),
            [] as Definition[],
          )(r.stdout)
        : [];
    }),
  );

/** One pipeline's runs key, deploy or build: the reads, the live re-reads and the invalidation
 * after a deploy all go through it, so they cannot drift apart. */
const runsKey = (az: Az, pipelineId: number): string => `az:${az.key}:deploys:${pipelineId}`;

/** How long a pipeline's runs are trusted. A deploy you just triggered should appear on the next
 * look, and anything that is deploying is read again on every poll regardless. */
const RUNS_TTL = 15_000;

/** One pipeline's runs as az answers them now, or `undefined` when the CLI could not answer —
 * which is unavailable, a different thing from "no runs". */
const readRuns = (az: Az, pipelineId: number): Effect.Effect<Run[] | undefined, never, Shell | Workspace> =>
  Effect.gen(function* () {
    const r = yield* shSoft([
      "az",
      "pipelines",
      "runs",
      "list",
      "--pipeline-ids",
      String(pipelineId),
      "--top",
      "50",
      ...az.args,
      "-o",
      "json",
    ]);
    return r.code === 0 ? yield* cliJson(RunsSchema, [] as Run[])(r.stdout) : undefined;
  });

/** Runs of one pipeline, with the parameters they were given, served from the cache while it has
 * them. A failed read is cached as no runs — which is why a caller about to act on the answer
 * reads live instead: `rereadRuns`. */
const runsOf = (az: Az, pipelineId: number): Effect.Effect<Run[], never, Capabilities> =>
  swr(
    runsKey(az, pipelineId),
    RUNS_TTL,
    Effect.map(readRuns(az, pipelineId), (runs) => runs ?? []),
  );

/** Read one pipeline's runs now and make that the cached answer. A failed read leaves the cache
 * alone and answers with what it holds, so one bad CLI call cannot turn a deploying environment
 * into "never deployed", and cannot hide a finished deploy behind that answer for a ttl. Seeding
 * the cache with the answer we already have is `swr` over a constant: there is no separate set,
 * and a second CLI call here would make every watch cost two. That seed is best-effort — a reader
 * that reached the key first may win the refresh — so this caller always returns the answer it
 * read, not whichever one the cache ended up holding. With nothing cached for the key there is
 * nothing to keep on failure, and the fallback below pays for a second CLI call. */
const rereadRuns = (az: Az, pipelineId: number): Effect.Effect<Run[], never, Capabilities> =>
  Effect.gen(function* () {
    const live = yield* readRuns(az, pipelineId);
    if (live === undefined) return yield* runsOf(az, pipelineId);
    yield* invalidate(runsKey(az, pipelineId));
    yield* swr(runsKey(az, pipelineId), RUNS_TTL, Effect.succeed(live));
    return live;
  });

/** One pipeline's runs: live when the caller is about to act on the answer (`refresh`), from the
 * cache otherwise. */
const runsNow = (az: Az, pipelineId: number, refresh: boolean): Effect.Effect<Run[], never, Capabilities> =>
  refresh ? rereadRuns(az, pipelineId) : runsOf(az, pipelineId);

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
export function latestFor(runs: Run[], environment: string, settings: DeploySettings, az: Az): Deployed {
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

/** Every service that has a deploy pipeline, and what each of its environments holds. The
 * workspace arrives through the `Workspace` capability — the dispatcher provides it from the
 * request's `workspace` parameter.
 *
 * `refresh` is the page's Refresh control, and it means "read the deploys now": every deploy
 * pipeline's runs are read live, and only replace the cached answer when the read succeeded.
 * Without it, rows come from the cache as usual and only what is moving is read again — an
 * environment that is deploying is the one state that must not be up to a cache lifetime old,
 * and it costs one `az` call per deploying service rather than one per pipeline. Pipeline names
 * and duration estimates are facts about pipelines, not about deployments, so both stay cached
 * either way. */
export const deployments = (
  refresh: boolean,
): Effect.Effect<{ services: Service[]; error?: string }, never, Capabilities> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    if (!az.project) {
      return { services: [], error: "no Azure DevOps project configured — run `az devops configure`" };
    }

    const pipelines = yield* allPipelines(az);
    if (pipelines.length === 0) return { services: [], error: "no pipelines found — is `az` logged in?" };

    const settings = yield* deploySettings();
    const byName = new Map(pipelines.map((p) => [p.name, p]));
    const deployPipelines = deployPipelinesIn(pipelines, settings);

    /** One row, built from one pipeline's runs. `latestFor` stays the only judge of what an
     * environment holds. */
    const rowFor = (pipeline: Definition, runs: Run[]): Service => {
      const name = serviceName(pipeline.name, settings);
      const build = byName.get(buildPipelineName(name, settings));
      return {
        name,
        pipeline: { id: pipeline.id, name: pipeline.name },
        build: build && { id: build.id, name: build.name },
        environments: settings.environments.map((e) => latestFor(runs, e, settings, az)),
      } satisfies Service;
    };

    /** A deploying environment says how long this pipeline usually takes, for the page's bar. A
     * settled one says nothing: there is no bar to draw. */
    const withPendingDuration = (row: Service): Effect.Effect<Service, never, Capabilities> =>
      Effect.gen(function* () {
        if (!row.environments.some((e) => e.state === "pending")) return row;
        const expectedMs = yield* expectedDuration(az, row.pipeline.id);
        return expectedMs === undefined
          ? row
          : {
              ...row,
              environments: row.environments.map((e) => (e.state === "pending" ? { ...e, expectedMs } : e)),
            };
      });

    const services = yield* Effect.forEach(
      deployPipelines,
      (pipeline) =>
        Effect.gen(function* () {
          // The button that decides reads every deploy pipeline live. A poll builds the row from
          // the cache and reads again only what is deploying, which is the one state that must
          // not be a ttl old. Neither touches a settled pipeline's runs.
          if (refresh) {
            return yield* withPendingDuration(rowFor(pipeline, yield* rereadRuns(az, pipeline.id)));
          }
          const cached = rowFor(pipeline, yield* runsOf(az, pipeline.id));
          if (!cached.environments.some((e) => e.state === "pending")) return cached;
          return yield* withPendingDuration(rowFor(pipeline, yield* rereadRuns(az, pipeline.id)));
        }),
      // Unbounded on purpose: one query per deploy pipeline, all independent.
      { concurrency: "unbounded" },
    );
    return { services };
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
  howMany = 5,
): Effect.Effect<Buildable[], never, Capabilities> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const project = az.project;
    const pipelines = yield* allPipelines(az);
    const settings = yield* deploySettings();
    const deploy = deployPipelineIn(pipelines, settings, service);

    if (autoDeployedApp(service)) {
      if (!deploy) return [];
      const runs = yield* runsNow(az, deploy.id, refresh);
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
      runsNow(az, build.id, refresh),
      deploy ? runsNow(az, deploy.id, refresh) : Effect.succeed([] as Run[]),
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

    const succeeded = runs
      .filter((r) => r.status === "completed" && r.result === "succeeded")
      .sort((a, b) => b.id - a.id)
      .slice(0, howMany);

    const versions = yield* Effect.all(
      succeeded.map((run) => Effect.map(versionOf(run, project), (version) => ({ run, version }))),
      // Unbounded on purpose: one version lookup per successful build, all independent.
      { concurrency: "unbounded" },
    );

    const finished: Buildable[] = versions
      .filter((v): v is { run: Run; version: string } => Boolean(v.version))
      .map(({ run, version }) => ({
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
  runs: Run[],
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
export function deployPipelinesIn(pipelines: Definition[], settings: DeploySettings): Definition[] {
  const [, deployPrefix] = settings.pipeline;
  return pipelines
    .filter((p) => p.name.startsWith(deployPrefix))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One service's deploy pipeline, when the project has one by the expected name. */
export function deployPipelineIn(
  pipelines: Definition[],
  settings: DeploySettings,
  service: string,
): Definition | undefined {
  return pipelines.find((p) => p.name === deployPipelineName(service, settings));
}

/** The parameter this pipeline calls the version, learnt from what it was given last time. */
function versionParameterOf(runs: Run[], settings: DeploySettings): string {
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
export const pipelineBranches = (service: string): Effect.Effect<BranchesResponse, never, Capabilities> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const pipelines = yield* allPipelines(az);
    const settings = yield* deploySettings();
    const pipeline = deployPipelineIn(pipelines, settings, service);
    if (!pipeline) return { branches: [] };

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
): Effect.Effect<{ runId: number; url?: string }, BadRequestError, Capabilities> =>
  Effect.gen(function* () {
    const settings = yield* deploySettings();
    const { environments, environmentParameter } = settings;
    if (!environments.includes(environment)) {
      return yield* new BadRequestError({ message: `unknown environment: ${environment}` });
    }
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    if (!az.project) {
      return yield* new BadRequestError({
        message: "no Azure DevOps project configured — run `az devops configure`",
      });
    }
    const pipelines = yield* allPipelines(az);
    const pipeline = deployPipelineIn(pipelines, settings, service);
    if (!pipeline) {
      return yield* new BadRequestError({ message: `no deploy pipeline for ${service}` });
    }

    const runs = yield* runsOf(az, pipeline.id);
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
