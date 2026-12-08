import { Effect, Result, Schema } from "effect";
import { Cache, Settings, Shell, Workspace, swr } from "@corvi/contracts/capabilities";
import { nameWithOwner } from "@corvi/github/issues";
import { env } from "@corvi/configuration/node";
import { azFor, azJson, type Az, type AzFailure } from "./azure.ts";

export type Run = {
  id: number;
  buildNumber: string;
  status: string;
  result?: string | null;
  sourceBranch: string;
  startTime?: string | null;
  finishTime?: string | null;
  definition?: { id?: number; name?: string };
};

export type Definition = { id: number; name: string; path: string };

/** Pipeline definitions as the definitions API lists them, as far as this file reads it. */
const DefinitionsSchema = Schema.Array(
  Schema.Struct({ id: Schema.Number, name: Schema.String, path: Schema.String }),
);

/** What `az pipelines runs list -o json` says about one run, as both halves of the extension read
 * it: the change card, and the deploy side that additionally asks for the parameters the run was
 * given (`templateParameters`, which only deploy pipelines carry). Stated once because it is one
 * CLI answer, and a field read differently by the two would be a bug neither could see. */
export const runFields = {
  id: Schema.Number,
  buildNumber: Schema.String,
  status: Schema.String,
  result: Schema.optional(Schema.NullOr(Schema.String)),
  // Always present from az, but absence is tolerated with an empty default: the value stays a
  // plain string, which is what every reader here assumes.
  sourceBranch: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  startTime: Schema.optional(Schema.NullOr(Schema.String)),
  finishTime: Schema.optional(Schema.NullOr(Schema.String)),
  definition: Schema.optional(
    Schema.Struct({ id: Schema.optional(Schema.Number), name: Schema.optional(Schema.String) }),
  ),
};

/** `az pipelines runs list -o json` output, as far as this file reads it. */
const RunsSchema = Schema.Array(Schema.Struct(runFields));

const AZURE_HISTORY_ENV = env("AZURE_HISTORY");
const AZURE_RUNS_ENV = env("AZURE_RUNS");

/** How many finished runs the duration estimate takes its window from. Branches differ, but the
 * same pipeline on the same agents is the best predictor available. */
const historySize = (): string => process.env[AZURE_HISTORY_ENV] ?? "10";

/** Runs shown per pipeline. The newest is what you look at; the rest are history. */
const runsPerPipeline = (): number => Number(process.env[AZURE_RUNS_ENV] ?? 3);

/** Both refs a change's builds can run on. Pull request validation builds run on the merge ref,
 * while CI-triggered pipelines (publishing a client, for instance) keep running on the branch,
 * so asking for only one of them hides half the builds once a pull request exists. */
export const refsFor = (branch: string, pr?: number): string[] =>
  pr ? [`refs/pull/${pr}/merge`, `refs/heads/${branch}`] : [`refs/heads/${branch}`];

/*
 * One call per distinct question, however many rows ask it: every repository of a change asks
 * Azure DevOps about the same branch at the same moment, and `az` costs a few hundred
 * milliseconds of CPU per invocation — it is a Python program, started afresh each time. The
 * sharing and the staleness both live in the contract's `Cache` capability.
 */

/** A pipeline changes repository about never; runs happen while you watch. Both are
 * served from the cache while the refresh runs, so neither number is ever waited for twice. */
const DEFINITIONS_TTL = 5 * 60_000;
const RUNS_TTL = 10_000;

/** Where a pipeline's definition lives, as `az pipelines show` says it. */
export type PipelineSource = {
  /** `owner/repo`, when the definition names one. */
  repository?: string;
  /** The branch a run uses when no other is chosen: `main`, already stripped of `refs/heads/`. */
  defaultBranch?: string;
  /** Why there is no repository, when there is none for a reason worth saying. */
  error?: string;
};

/** `az pipelines show -o json`, as far as this file reads it. The id is required: an answer without
 * it is not a pipeline definition, and must not be kept as one with no repository. */
const ShowSchema = Schema.Struct({
  id: Schema.Number,
  repository: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.NullOr(Schema.String)),
      defaultBranch: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});

/**
 * The repository a pipeline's YAML lives in, and the branch it runs on when nobody chooses.
 *
 * Neither is on a run — `runs list` reports `repository.type` and a `repository.name` of null — so
 * the definition itself is the join, which is why the change card's pipeline lookup asks by
 * repository and this asks the other way round. Cached with the definitions: a pipeline changes
 * repository about never, and this is one process to ask. A failed call is not cached: it answers
 * `error`, and the next ask tries again.
 */
export const pipelineSource = (
  az: Az,
  pipelineId: number,
): Effect.Effect<PipelineSource, never, Shell | Workspace | Cache> =>
  swr(
    `az:${az.key}:definition:${pipelineId}`,
    DEFINITIONS_TTL,
    Effect.gen(function* () {
      const show = yield* azJson(
        ["az", "pipelines", "show", "--id", String(pipelineId), ...az.args, "-o", "json"],
        ShowSchema,
        { id: pipelineId },
      );
      const repository = show.repository?.name ?? undefined;
      const defaultBranch = show.repository?.defaultBranch?.replace(/^refs\/heads\//, "");
      const source: PipelineSource = {
        ...(repository === undefined ? {} : { repository }),
        ...(defaultBranch === undefined || defaultBranch === "" ? {} : { defaultBranch }),
      };
      return source;
    }),
  ).pipe(Effect.catch((failed) => Effect.succeed({ error: failed.message })));

/** `az devops invoke --area build --resource definitions` output, as far as this file reads it. */
const DefinitionListSchema = Schema.Struct({ value: DefinitionsSchema });

/**
 * The pipelines that build this repository, asked by the GitHub repository they name. Runs come
 * back with `repository.name` null, so the definition is the join; and pipeline folders do not
 * reliably follow repository names (a library's pipeline in its sibling's folder), so neither is
 * the folder. A repository without a GitHub remote, or a workspace without a project, has none.
 * A failed `az` call is a failure, so the card says Azure DevOps could not be read rather than
 * that this repository has no pipelines.
 */
const listDefinitions = (
  az: Az,
  repo: string,
): Effect.Effect<readonly Definition[], AzFailure, Shell | Workspace | Cache> =>
  Effect.gen(function* () {
    const repository = yield* nameWithOwner(repo).pipe(Effect.catch(() => Effect.void));
    const { project, organization } = az;
    if (!repository || !project) return [];
    return yield* swr(
      `az:${az.key}:definitions:${repository}`,
      DEFINITIONS_TTL,
      Effect.gen(function* () {
        const listed = yield* azJson(
          [
            "az",
            "devops",
            "invoke",
            "--area",
            "build",
            "--resource",
            "definitions",
            "--api-version",
            "7.0",
            "--route-parameters",
            `project=${project}`,
            "--query-parameters",
            `repositoryId=${repository}`,
            "repositoryType=GitHub",
            // `invoke` has no --project: the project travels in the route above.
            ...(organization ? ["--organization", organization] : []),
            "-o",
            "json",
          ],
          DefinitionListSchema,
          { value: [] as Definition[] },
        );
        return listed.value;
      }),
    );
  });

const runsFor = (
  az: Az,
  refs: string[],
): Effect.Effect<readonly Run[], AzFailure, Shell | Workspace | Cache> =>
  Effect.gen(function* () {
    // One query per ref; grouping per pipeline happens here rather than in a query per pipeline.
    // The branch ref is the same for every repository of a change, so this is asked six times at
    // once and answered once.
    // A failed read is not cached, so the next poll asks again rather than repeating the failure.
    // Each read settles before a failure is raised: failing fast would interrupt a sibling read
    // that is filling the shared cache for everyone else.
    const results = yield* Effect.all(
      refs.map((ref) =>
        swr(
          `az:${az.key}:branch-runs:${ref}`,
          RUNS_TTL,
          azJson(
            ["az", "pipelines", "runs", "list", "--branch", ref, "--top", "50", ...az.args, "-o", "json"],
            RunsSchema,
            [] as Run[],
          ),
        ).pipe(Effect.result),
      ),
      // Unbounded: the shared CLI semaphore caps how many of these run at once.
      { concurrency: "unbounded" },
    );
    const byId = new Map<number, Run>();
    for (const result of results) {
      if (Result.isFailure(result)) return yield* Effect.fail(result.failure);
      for (const run of result.success) byId.set(run.id, run);
    }
    // Newest first, so slicing per pipeline keeps the most recent runs.
    return [...byId.values()].sort((a, b) => b.id - a.id);
  });

/**
 * How many runs of this repository's pipelines are in flight for this change — the one number
 * the overview needs. Both queries behind it are the cached ones the dashboard uses, so asking
 * for it costs nothing extra while a change is open, and it skips durations, logs and versions.
 * Azure DevOps that cannot be read is a failure, not zero: "pipelines idle" would be a guess.
 */
export const activeRuns = (
  change: { branch: string; workspace?: string },
  repo: string,
  pr?: number,
): Effect.Effect<number, AzFailure, Shell | Workspace | Cache | Settings> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const [definitions, runs] = yield* Effect.all([
      listDefinitions(az, repo),
      runsFor(az, refsFor(change.branch, pr)),
    ]);
    const mine = new Set(definitions.map((d) => d.id));
    return runs.filter((r) => {
      const id = r.definition?.id;
      return r.status !== "completed" && id !== undefined && mine.has(id);
    }).length;
  });

/** Typical duration of a pipeline's finished runs, across branches: the median of the successful
 * ones. A failed or canceled run stops early, so counting it would read as speed; a mean lets one
 * slow run — a cold agent, a re-run — speak for all of them, while the median moves once the slow
 * ones reach half the window. */
// Pure and synchronous: nothing for an Effect to wrap.
export function typicalDuration(runs: readonly Run[]): number | undefined {
  const durations = runs
    .filter((r) => r.status === "completed" && r.result === "succeeded")
    .map((r) =>
      r.startTime && r.finishTime ? new Date(r.finishTime).getTime() - new Date(r.startTime).getTime() : 0,
    )
    .filter((ms) => ms > 0)
    .sort((a, b) => a - b);
  if (durations.length === 0) return undefined;
  // The middle value, or both middles when the count is even. `slice` is bounds-checked, so no
  // unchecked index assertion is needed even for a window of one.
  const middle = Math.floor(durations.length / 2);
  const middles =
    durations.length % 2 === 0
      ? durations.slice(middle - 1, middle + 1)
      : durations.slice(middle, middle + 1);
  return Math.round(middles.reduce((a, b) => a + b, 0) / middles.length);
}

/** How long a run of this pipeline usually takes ({@link typicalDuration}); unknown when `az` could
 * not say, which is not cached, so the next run in flight asks again. */
export const expectedDuration = (
  az: Az,
  definitionId: number,
): Effect.Effect<number | undefined, never, Shell | Workspace | Cache> =>
  swr(
    `az:${az.key}:duration:${definitionId}`,
    DEFINITIONS_TTL,
    Effect.gen(function* () {
      const runs = yield* azJson(
        [
          "az",
          "pipelines",
          "runs",
          "list",
          "--pipeline-ids",
          String(definitionId),
          "--status",
          "completed",
          "--top",
          historySize(),
          ...az.args,
          "-o",
          "json",
        ],
        RunsSchema,
        [] as Run[],
      );
      return typicalDuration(runs);
    }),
  ).pipe(Effect.catch(() => Effect.succeed(undefined)));

/** The artifact version a build produced, as printed by the pipelines themselves. */
const VERSION_PATTERNS = [
  /Version is: '([^']+)'/,
  // Deliberately loose: docker prints the tag after a full image reference
  // ("pushing manifest for registry/app:20260818.4"), which a \b anchor would miss.
  /pushing manifest for \S*?([0-9]{8}\.\d+)\b/,
  // The image reference has no spaces, so `\S*` and not `.*`: on a log line of repeated prefixes
  // `.*` backtracks polynomially.
  /Built and pushed image as \S*:([0-9]{8}\.\d+)\b/,
];

// Pure and synchronous: nothing for an Effect to wrap.
export function versionInLines(lines: readonly string[]): string | undefined {
  for (const line of lines) {
    for (const pattern of VERSION_PATTERNS) {
      const match = pattern.exec(line);
      if (match) return match[1];
    }
  }
  return undefined;
}

/** `devops invoke` has no `--project`, and takes no default organisation from the target: both are
 * said explicitly, so a workspace's logs are read from its own organisation. */
const invokeTarget = (az: Az): string[] => (az.organization ? ["--organization", az.organization] : []);

/** Log ids of a run, newest step last. */
const logIds = (
  az: Az,
  project: string,
  pipelineId: number,
  runId: number,
): Effect.Effect<readonly number[], AzFailure, Shell | Workspace> =>
  Effect.gen(function* () {
    const parsed = yield* azJson(
      [
        "az",
        "devops",
        "invoke",
        "--area",
        "pipelines",
        "--resource",
        "logs",
        "--api-version",
        "7.0",
        "--route-parameters",
        `project=${project}`,
        `pipelineId=${pipelineId}`,
        `runId=${runId}`,
        ...invokeTarget(az),
        "-o",
        "json",
      ],
      // The list is required: an answer without it is not "no logs", and must not be kept as a
      // run that printed no version.
      Schema.Struct({ logs: Schema.Array(Schema.Struct({ id: Schema.Number })) }),
      { logs: [] },
    );
    return parsed.logs.map((l) => l.id);
  });

const logLines = (
  az: Az,
  project: string,
  runId: number,
  logId: number,
): Effect.Effect<readonly string[], AzFailure, Shell | Workspace> =>
  Effect.gen(function* () {
    const log = yield* azJson(
      [
        "az",
        "devops",
        "invoke",
        "--area",
        "build",
        "--resource",
        "logs",
        "--api-version",
        "7.0",
        "--route-parameters",
        `project=${project}`,
        `buildId=${runId}`,
        `logId=${logId}`,
        ...invokeTarget(az),
        "-o",
        "json",
      ],
      Schema.Struct({ value: Schema.Array(Schema.String) }),
      { value: [] },
    );
    return log.value;
  });

/** A finished run's logs never change, so a version is looked up once and kept — in the
 * shared cache, under the run id, rather than a module-local memo: the answer is a pure
 * function of the run, and the cache's single-flight refresh already shares it. Tests reset
 * it with `clearCache`, like every other cached answer. A log `az` could not read is not kept:
 * "printed no version" is a fact about the run, and a failed call is not. A run id is unique only
 * within its organisation, so the key and the log reads are the target's. */
export const versionOf = (
  run: Run,
  az: Az,
): Effect.Effect<string | undefined, never, Shell | Workspace | Cache> =>
  Effect.suspend(() => {
    // Only successful builds produced an artifact worth naming. The absent answer is `undefined`
    // in a `string | undefined` channel, so `Effect.void` would widen the public type.
    if (run.status !== "completed" || run.result !== "succeeded") return Effect.sync(() => undefined);
    const pipelineId = run.definition?.id;
    const { project } = az;
    if (pipelineId === undefined || !project) return Effect.sync(() => undefined);
    return Effect.flatMap(Cache, (cache) =>
      cache.swr(
        `az:${az.key}:run-version:${run.id}`,
        24 * 60 * 60_000,
        findVersion(az, project, pipelineId, run.id),
      ),
    ).pipe(Effect.catch(() => Effect.succeed(undefined)));
  });

const findVersion = (
  az: Az,
  project: string,
  pipelineId: number,
  runId: number,
): Effect.Effect<string | undefined, AzFailure, Shell | Workspace> =>
  Effect.gen(function* () {
    // Publishing happens at the end of a build, so the last steps are searched first: in practice
    // the version turns up in the first batch.
    // A log that could not be read makes the answer unknown rather than "printed none" — and
    // rather than an older log's version, which the unread newer one might have superseded.
    const ids = [...(yield* logIds(az, project, pipelineId, runId))].sort((a, b) => b - a);
    let unread: AzFailure | undefined;
    for (let i = 0; i < ids.length; i += 5) {
      const batch = yield* Effect.all(
        ids
          .slice(i, i + 5)
          .map((id) =>
            Effect.result(Effect.map(logLines(az, project, runId, id), (lines) => versionInLines(lines))),
          ),
        // Unbounded: the shared CLI semaphore caps how many of these run at once.
        { concurrency: "unbounded" },
      );
      for (const read of batch) {
        if (Result.isFailure(read)) unread ??= read.failure;
        else if (read.success) return unread ? yield* Effect.fail(unread) : read.success;
      }
    }
    if (unread) return yield* Effect.fail(unread);
    return undefined;
  });

// Pure and synchronous: nothing for an Effect to wrap.

/** Where a run can be looked at in Azure DevOps. Undefined when we do not know the
 * organisation or project, which is the same condition that makes everything else here empty. */
export function buildUrl(id: number, az: Az): string | undefined {
  const { organization, project } = az;
  return organization && project
    ? `${organization}/${encodeURIComponent(project)}/_build/results?buildId=${id}`
    : undefined;
}

// Pure and synchronous: nothing for an Effect to wrap.

/** One run of a pipeline, with what the card adds to the CLI's answer: where it can be opened,
 * how long such a run usually takes (asked only for a run still in flight), and the version a
 * successful build printed. */
export type PipelineRunFacts = {
  readonly run: Run;
  readonly url: string | undefined;
  readonly expectedMs: number | undefined;
  readonly version: string | undefined;
};

/** The pipelines building this repository, each with its newest runs for this change's refs. */
export type PipelineFacts =
  | { readonly kind: "unavailable"; readonly message: string }
  | {
      readonly kind: "found";
      readonly pipelines: readonly {
        readonly definition: Definition;
        readonly runs: readonly PipelineRunFacts[];
      }[];
    };

/** This repository's pipelines and their runs for this ref (and the pull request's merge ref),
 * as provider facts with no presentation: `./widget.ts` renders them. */
export const pipelineFacts = (
  change: { branch: string; workspace?: string },
  repo: string,
  pr?: number,
): Effect.Effect<PipelineFacts, never, Shell | Workspace | Cache | Settings> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const refs = refsFor(change.branch, pr);
    const listed = yield* Effect.result(Effect.all([listDefinitions(az, repo), runsFor(az, refs)]));
    if (Result.isFailure(listed)) return { kind: "unavailable", message: listed.failure.message };
    const [definitions, runs] = listed.success;

    // Definitions are the ones building this repository; runs that match none of them are
    // ignored, which is what keeps the project's other repositories out of the card.
    const byDefinition = new Map<number, Run[]>(definitions.map((d) => [d.id, []]));
    for (const run of runs) {
      const id = run.definition?.id;
      if (id !== undefined && byDefinition.has(id)) byDefinition.get(id)!.push(run);
    }

    // Only pipelines with something in flight need a duration estimate, so the extra query is
    // paid for exactly when there is a progress bar to draw.
    const running = definitions.filter((d) =>
      (byDefinition.get(d.id) ?? []).some((run) => run.status !== "completed"),
    );
    const expected = new Map(
      yield* Effect.all(
        running.map((d) =>
          Effect.map(expectedDuration(az, d.id), (ms): [number, number | undefined] => [d.id, ms]),
        ),
        // Unbounded: the shared CLI semaphore caps how many of these run at once.
        { concurrency: "unbounded" },
      ),
    );

    const pipelines = yield* Effect.all(
      definitions.map((definition) =>
        Effect.gen(function* () {
          const mine = (byDefinition.get(definition.id) ?? []).slice(0, runsPerPipeline());
          const facts = yield* Effect.forEach(
            mine,
            (run) =>
              Effect.map(
                // The version each successful build produced, read from its logs.
                versionOf(run, az),
                (version): PipelineRunFacts => ({
                  run,
                  url: buildUrl(run.id, az),
                  expectedMs: run.status === "completed" ? undefined : expected.get(definition.id),
                  version: version || undefined,
                }),
              ),
            // Unbounded: the shared CLI semaphore caps how many of these run at once.
            { concurrency: "unbounded" },
          );
          return { definition, runs: facts };
        }),
      ),
      // Unbounded: the shared CLI semaphore caps how many of these run at once.
      { concurrency: "unbounded" },
    );
    return { kind: "found", pipelines };
  });
