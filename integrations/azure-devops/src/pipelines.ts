import { Effect, Schema } from "effect";
import type { WidgetItemDto as WidgetItem, WidgetStateDto as WidgetState } from "@corvi/contracts/api";
import { Cache, Changes, Settings, Shell, Workspace, swr } from "@corvi/contracts/capabilities";
import { cliJson, shSoft } from "@corvi/shell/cli";
import { nameWithOwner } from "@corvi/github/issues";
import { env } from "@corvi/configuration/node";
import { azFor, type Az } from "./azure.ts";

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

/** How many finished runs the duration estimate takes its window from. Branches differ, but the
 * same pipeline on the same agents is the best predictor available. */
const historySize = (): string => process.env[env("AZURE_HISTORY")] ?? "10";

/** Runs shown per pipeline. The newest is what you look at; the rest are history. */
const runsPerPipeline = (): number => Number(process.env[env("AZURE_RUNS")] ?? 3);

/** The environment variables the extension's declared settings name, so the settings page's
 * lock and the settings read cannot drift apart. */
const AZURE_HISTORY_ENV = env("AZURE_HISTORY");
const AZURE_RUNS_ENV = env("AZURE_RUNS");

/** A queued or running build is pending; anything but success is a problem worth a red dot. */
// Pure and synchronous: nothing for an Effect to wrap.
export function runState(run: Run): WidgetState {
  if (run.status !== "completed") return "pending";
  switch (run.result) {
    case "succeeded":
      return "ok";
    case "partiallySucceeded":
    case "canceled":
      return "warn";
    default:
      return "error";
  }
}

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

/** `az pipelines show -o json`, as far as this file reads it. */
const ShowSchema = Schema.Struct({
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
 * repository about never, and this is one process to ask.
 */
export const pipelineSource = (
  az: Az,
  pipelineId: number,
): Effect.Effect<PipelineSource, never, Shell | Workspace | Cache> =>
  swr(
    `az:${az.key}:definition:${pipelineId}`,
    DEFINITIONS_TTL,
    Effect.gen(function* () {
      const r = yield* shSoft([
        "az",
        "pipelines",
        "show",
        "--id",
        String(pipelineId),
        ...az.args,
        "-o",
        "json",
      ]);
      if (r.code !== 0) {
        return { error: r.stderr.split("\n")[0]?.trim() || r.stdout.split("\n")[0]?.trim() };
      }
      const show = yield* cliJson(
        ShowSchema,
        {} as { repository?: { name?: string | null; defaultBranch?: string | null } },
      )(r.stdout);
      const repository = show.repository?.name ?? undefined;
      const defaultBranch = show.repository?.defaultBranch?.replace(/^refs\/heads\//, "");
      return {
        ...(repository === undefined ? {} : { repository }),
        ...(defaultBranch === undefined || defaultBranch === "" ? {} : { defaultBranch }),
      };
    }),
  );

/** `az devops invoke --area build --resource definitions` output, as far as this file reads it. */
const DefinitionListSchema = Schema.Struct({ value: DefinitionsSchema });

/**
 * The pipelines that build this repository, asked by the GitHub repository they name. Runs come
 * back with `repository.name` null, so the definition is the join; and pipeline folders do not
 * reliably follow repository names (a library's pipeline in its sibling's folder), so neither is
 * the folder. A repository without a GitHub remote, or a workspace without a project, has none.
 */
const listDefinitions = (
  az: Az,
  repo: string,
): Effect.Effect<Definition[], never, Shell | Workspace | Cache> =>
  Effect.gen(function* () {
    const repository = yield* nameWithOwner(repo).pipe(Effect.catch(() => Effect.succeed(undefined)));
    const { project, organization } = az;
    if (!repository || !project) return [];
    return yield* swr(
      `az:${az.key}:definitions:${repository}`,
      DEFINITIONS_TTL,
      Effect.gen(function* () {
        const r = yield* shSoft([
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
        ]);
        return r.code === 0
          ? (yield* cliJson(DefinitionListSchema, { value: [] as Definition[] })(r.stdout)).value
          : [];
      }),
    );
  });

const runsFor = (
  az: Az,
  refs: string[],
): Effect.Effect<{ runs: Run[]; error?: string }, never, Shell | Workspace | Cache> =>
  Effect.gen(function* () {
    // One query per ref; grouping per pipeline happens here rather than in a query per pipeline.
    // The branch ref is the same for every repository of a change, so this is asked six times at
    // once and answered once.
    const results = yield* Effect.all(
      refs.map((ref) =>
        swr(
          `az:${az.key}:runs:${ref}`,
          RUNS_TTL,
          shSoft([
            "az",
            "pipelines",
            "runs",
            "list",
            "--branch",
            ref,
            "--top",
            "50",
            ...az.args,
            "-o",
            "json",
          ]),
        ),
      ),
      // Unbounded: the shared CLI semaphore caps how many of these run at once.
      { concurrency: "unbounded" },
    );
    const failed = results.find((r) => r.code !== 0);
    if (failed) return { runs: [], error: (failed.stderr || failed.stdout).split("\n")[0] };
    const byId = new Map<number, Run>();
    for (const r of results) {
      for (const run of yield* cliJson(RunsSchema, [] as Run[])(r.stdout)) {
        byId.set(run.id, run);
      }
    }
    // Newest first, so slicing per pipeline keeps the most recent runs.
    return { runs: [...byId.values()].sort((a, b) => b.id - a.id) };
  });

/**
 * How many runs of this repository's pipelines are in flight for this change — the one number
 * the overview needs. Both queries behind it are the cached ones the dashboard uses, so asking
 * for it costs nothing extra while a change is open, and it skips durations, logs and versions.
 */
export const activeRuns = (
  change: { branch: string; workspace?: string },
  repo: string,
  pr?: number,
): Effect.Effect<number, never, Shell | Workspace | Cache | Settings> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const [definitions, { runs, error }] = yield* Effect.all([
      listDefinitions(az, repo),
      runsFor(az, refsFor(change.branch, pr)),
    ]);
    if (error) return 0;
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
export function typicalDuration(runs: Run[]): number | undefined {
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

export const expectedDuration = (
  az: Az,
  definitionId: number,
): Effect.Effect<number | undefined, never, Shell | Workspace | Cache> =>
  swr(
    `az:${az.key}:duration:${definitionId}`,
    DEFINITIONS_TTL,
    Effect.gen(function* () {
      const r = yield* shSoft([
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
      ]);
      return r.code === 0 ? typicalDuration(yield* cliJson(RunsSchema, [] as Run[])(r.stdout)) : undefined;
    }),
  );

/** The artifact version a build produced, as printed by the pipelines themselves. */
const VERSION_PATTERNS = [
  /Version is: '([^']+)'/,
  // Deliberately loose: docker prints the tag after a full image reference
  // ("pushing manifest for registry/app:20260818.4"), which a \b anchor would miss.
  /pushing manifest for \S*?([0-9]{8}\.\d+)\b/,
  /Built and pushed image as .*:([0-9]{8}\.\d+)\b/,
];

// Pure and synchronous: nothing for an Effect to wrap.
export function versionInLines(lines: string[]): string | undefined {
  for (const line of lines) {
    for (const pattern of VERSION_PATTERNS) {
      const match = pattern.exec(line);
      if (match) return match[1];
    }
  }
  return undefined;
}

/** Log ids of a run, newest step last. */
const logIds = (
  project: string,
  pipelineId: number,
  runId: number,
): Effect.Effect<number[], never, Shell | Workspace> =>
  Effect.gen(function* () {
    const r = yield* shSoft([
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
      "-o",
      "json",
    ]);
    if (r.code !== 0) return [];
    const parsed = yield* cliJson(
      Schema.Struct({ logs: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.Number }))) }),
      {} as { logs?: { id: number }[] },
    )(r.stdout);
    return parsed.logs?.map((l) => l.id) ?? [];
  });

const logLines = (
  project: string,
  runId: number,
  logId: number,
): Effect.Effect<string[], never, Shell | Workspace> =>
  Effect.gen(function* () {
    const r = yield* shSoft([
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
      "-o",
      "json",
    ]);
    return r.code === 0
      ? yield* Effect.map(
          cliJson(
            Schema.Struct({ value: Schema.optional(Schema.Array(Schema.String)) }),
            {} as { value?: string[] },
          )(r.stdout),
          (v) => v.value ?? [],
        )
      : [];
  });

/** A finished run's logs never change, so a version is looked up once and kept — in the
 * shared cache, under the run id, rather than a module-local memo: the answer is a pure
 * function of the run, and the cache's single-flight refresh already shares it. Tests reset
 * it with `clearCache`, like every other cached answer. */
export const versionOf = (
  run: Run,
  project: string,
): Effect.Effect<string | undefined, never, Shell | Workspace | Cache> =>
  Effect.suspend(() => {
    // Only successful builds produced an artifact worth naming. The absent answer is `undefined`
    // in a `string | undefined` channel, so `Effect.void` would widen the public type.
    if (run.status !== "completed" || run.result !== "succeeded") return Effect.sync(() => undefined);
    const pipelineId = run.definition?.id;
    if (pipelineId === undefined) return Effect.sync(() => undefined);
    return Effect.flatMap(Cache, (cache) =>
      cache.swr(`az:version:${run.id}`, 24 * 60 * 60_000, findVersion(project, pipelineId, run.id)),
    );
  });

const findVersion = (
  project: string,
  pipelineId: number,
  runId: number,
): Effect.Effect<string | undefined, never, Shell | Workspace> =>
  Effect.gen(function* () {
    // Publishing happens at the end of a build, so the last steps are searched first: in practice
    // the version turns up in the first batch.
    const ids = (yield* logIds(project, pipelineId, runId)).sort((a, b) => b - a);
    for (let i = 0; i < ids.length; i += 5) {
      const batch = yield* Effect.all(
        ids
          .slice(i, i + 5)
          .map((id) => Effect.map(logLines(project, runId, id), (lines) => versionInLines(lines))),
        // Unbounded: the shared CLI semaphore caps how many of these run at once.
        { concurrency: "unbounded" },
      );
      const found = batch.find(Boolean);
      if (found) return found;
    }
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

/** One row per pipeline of this repository, with its runs for this ref as children. An empty
 * answer is no row at all rather than a row saying so: a repository built by GitHub Actions, or
 * by pipelines in another project, has nothing here to show. */
export const pipelineItems = (
  change: { branch: string; workspace?: string },
  repo: string,
  pr?: number,
): Effect.Effect<{ items: WidgetItem[]; count: number }, never, Shell | Workspace | Cache | Settings> =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const az = yield* azFor(workspace);
    const refs = refsFor(change.branch, pr);
    const [definitions, { runs, error }] = yield* Effect.all([listDefinitions(az, repo), runsFor(az, refs)]);
    if (error) {
      return {
        items: [{ label: "pipelines", detail: error, state: "error" }],
        count: 0,
      };
    }

    const { project } = az;
    const url = (id: number): string | undefined => buildUrl(id, az);

    // Definitions are the ones building this repository; runs that match none of them are
    // ignored, which is what keeps the project's other repositories out of this widget.
    const byDefinition = new Map<number, Run[]>(definitions.map((d) => [d.id, []]));
    for (const run of runs) {
      const id = run.definition?.id;
      if (id !== undefined && byDefinition.has(id)) byDefinition.get(id)!.push(run);
    }

    let count = 0;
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

    const items: WidgetItem[] = yield* Effect.all(
      definitions.map((definition) =>
        Effect.gen(function* () {
          const mine = (byDefinition.get(definition.id) ?? []).slice(0, runsPerPipeline());
          count += mine.length;
          const children = mine.map((run): WidgetItem => {
            const done = run.status === "completed";
            return {
              label: run.buildNumber,
              detail: done ? (run.result ?? "completed") : run.status,
              url: url(run.id),
              state: runState(run),
              // A finished build is as old as its finish time. A running one says nothing here:
              // its progress bar is already counting the same seconds, from the same moment.
              at: done ? (run.finishTime ?? run.startTime ?? undefined) : undefined,
              progress:
                !done && run.startTime
                  ? {
                      startedAt: run.startTime,
                      expectedMs: expected.get(definition.id),
                    }
                  : undefined,
            };
          });
          // The version each successful build produced, read from its logs.
          if (project) {
            yield* Effect.forEach(
              mine.map((run, index) => ({ run, index })),
              ({ run, index }) =>
                Effect.gen(function* () {
                  const version = yield* versionOf(run, project);
                  const child = children[index]!;
                  if (version) {
                    child.detail = [child.detail, version].filter(Boolean).join(" · ");
                  }
                }),
              // Unbounded: the shared CLI semaphore caps how many of these run at once.
              { concurrency: "unbounded", discard: true },
            );
          }
          return {
            label: definition.name,
            // Runs speak for themselves when listed; their absence does not.
            detail: children.length
              ? undefined
              : `no runs for ${pr ? "this pull request or branch" : "this branch"}`,
            // The newest run is the truth about a pipeline: an older failure that a later run fixed
            // must not keep the dot red. The failed run keeps its own red dot in the list.
            state: children[0]?.state ?? "none",
            children,
          };
        }),
      ),
      // Unbounded: the shared CLI semaphore caps how many of these run at once.
      { concurrency: "unbounded" },
    );

    return { items, count };
  });
