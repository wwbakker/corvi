/** The application's implementations of the lifecycle workflow's ports.
 *
 * The workflow declares its ports (`ChangeLifecycle`, `Issues`, `PullRequests`,
 * `TerminalSessions`); this module answers them by composing capability layers with the included
 * integrations' named exports (`@corvi/jira`, `@corvi/github`) and the runtime's config and
 * cache. It is composition, not policy: a port is answered here by wiring, and an integration
 * grows a named export rather than a hook. Nothing here imports a workflow implementation from
 * an integration.
 */
import { Effect, Layer } from "effect";

import { layer as changesNodeLayer, progressLayer, shelvesLayer, storeLayer } from "@corvi/changes/node";
import type { AgentTranscripts } from "@corvi/agents/transcripts";
import { childEnv } from "../capabilities/env.ts";
import {
  claudeProjectsRoot,
  claudeProjectsRoots,
  opencodeIfUsed,
  piSessionRoots,
  transcriptsLayer,
} from "@corvi/agents/node";
import type { RootPair } from "@corvi/changes/node";
import type { OperationProgress } from "@corvi/changes/progress";
import { ChangeRepositories } from "@corvi/changes/repositories";
import { specFromRepository } from "@corvi/changes/rules";
import type { Change as CorviChange, Repository } from "@corvi/contracts/changes";
import type { Repositories } from "@corvi/repositories";
import {
  ChangeLifecycle,
  Issues,
  ProviderError,
  PullRequests,
  TerminalError,
  TerminalSessions,
  layer as changeLifecycleLayer,
  type PullRequestState,
} from "@corvi/workflows/lifecycle";

/** Re-exported so a server test can drive the terminal-stop capability this layer implements
 * without depending on the workflows package's own entry point. */
export { TerminalSessions } from "@corvi/workflows/lifecycle";
export { repositoriesOverShell } from "./repositories-layer.ts";
import { ChangeWork, layer as changeWorkCapabilityLayer } from "@corvi/workflows";
import { ChangeShelves, layer as changeShelvesWorkflowLayer } from "@corvi/workflows/shelves";
import type { Change as ChangeRecord, CompletionStep } from "@corvi/changes/record";
import type { Workspace as WorkspaceShape } from "@corvi/configuration/config";
import { messageOf } from "../capabilities/effect/support.ts";
import { capabilitiesLayer, cacheLive, ChangesLive, GitFactsLive } from "../integrations/services.ts";
import { prLooseEnds } from "@corvi/github";
import { closeIssueOnComplete, planIssueClose } from "@corvi/github/issues";
import { jiraLooseEnds, moveIssueOnComplete, planIssueCompletion } from "@corvi/jira";
import { stopHostTerminals } from "../terminals/server/index.ts";
import { cachedReadiness, forgetPrs, mergePr, refreshReadiness } from "@corvi/github/client";
import type { Cache, Changes, GitFacts } from "@corvi/contracts/capabilities";
import { runtimeCache } from "../capabilities/runtime.ts";
import { runtimeConfig } from "../workspace/server/index.ts";
import { repositoriesOverShell } from "./repositories-layer.ts";
import { readChange } from "./server/store.ts";
import { changeOwner } from "../terminals/server/owner.ts";

/** Build the wire/record view of a change when its on-disk record is unavailable (e.g. tests). */
const recordFromDomain = (change: CorviChange, links: readonly Repository[]): ChangeRecord => ({
  id: change.changeId,
  title: change.title,
  branch: change.branch,
  checkouts: links.map(specFromRepository),
  state: change.phase,
  createdAt: change.createdAt,
  ...(change.completedAt ? { completedAt: change.completedAt } : {}),
});

/** Read the change record (including provider extension metadata), falling back to the domain
 * model and repository links when running against an in-memory store. */
const readChangeRecordFor = (
  provider: string,
  links: {
    readonly listRepositories: (id: CorviChange["changeId"]) => Effect.Effect<readonly Repository[], unknown>;
  },
  change: CorviChange,
): Effect.Effect<ChangeRecord, ProviderError> =>
  readChange(change.changeId).pipe(
    Effect.mapError((error) => providerError(provider, "read", error)),
    Effect.flatMap((record) =>
      record
        ? Effect.succeed(record)
        : links.listRepositories(change.changeId).pipe(
            Effect.map((all) => recordFromDomain(change, all)),
            Effect.mapError((error) => providerError(provider, "resolve", error)),
          ),
    ),
  );

/** A provider failure the page can read: it always names the operation, and carries the inner
 * error's sentence when there is one — an inner error with an empty message (a TaggedError
 * without one, a CLI that said nothing) would otherwise reach the transport boundary as an
 * empty string, which is rendered as the error's type name instead of what failed. */
export const providerError = (provider: string, operation: string, error: unknown): ProviderError => {
  const detail = messageOf(error);
  return new ProviderError({
    provider,
    operation,
    message: detail ? `${provider} ${operation}: ${detail}` : `${provider} ${operation} failed`,
    cause: error,
  });
};

/** The GitHub vendor behind the pull-request port. `fresh` is the click path: it forgets the
 * change's cached reads and fetches before deciding. Only the read models and the answer cache
 * are provided here — never a Shell — so a scripted Shell in context still sees every
 * command. */
export const pullRequestsLayer = (): Layer.Layer<PullRequests, never, ChangeRepositories> =>
  Layer.effect(
    PullRequests,
    Effect.gen(function* () {
      const links = yield* ChangeRepositories;

      const linkFor = (change: CorviChange, repositoryId: string): Effect.Effect<Repository, ProviderError> =>
        links.listRepositories(change.changeId).pipe(
          Effect.mapError((error) => providerError("github", "resolve", error)),
          Effect.flatMap((all) => {
            const found = all.find((entry) => entry.repositoryId === repositoryId);
            return found
              ? Effect.succeed(found)
              : Effect.fail(
                  new ProviderError({
                    provider: "github",
                    operation: "resolve",
                    message: "the repository is not part of the change",
                  }),
                );
          }),
        );

      const recordFor = (change: CorviChange): Effect.Effect<ChangeRecord, ProviderError> =>
        readChangeRecordFor("github", links, change);

      /** What the provider code needs from the host: the read models it reads through and the
       * answer cache it invalidates. Built per call, so the cache is the one the runtime holds
       * then. */
      const providerNeeds = (): Layer.Layer<Cache | Changes | GitFacts> =>
        Layer.mergeAll(ChangesLive, GitFactsLive, cacheLive(runtimeCache()));

      return {
        readiness: ({ change, repository, fresh }) =>
          Effect.gen(function* () {
            const link = yield* linkFor(change, repository.repositoryId);
            const record = yield* recordFor(change);
            if (fresh) yield* forgetPrs(record);
            // The click that decides is live; the poll that orients reads what the cards already
            // read. Both apply the same verdict.
            const observed = yield* (
              fresh
                ? refreshReadiness(record, link.originalLocation)
                : cachedReadiness(record, link.originalLocation)
            ).pipe(Effect.mapError((e) => providerError("github", "readiness", e)));
            const state: PullRequestState = observed.ready
              ? observed.merged
                ? { repository, number: 0, ready: true, merged: true }
                : { repository, number: observed.number, ready: true, merged: false }
              : {
                  repository,
                  number: 0,
                  ready: false,
                  merged: false,
                  reason: observed.reason,
                  kind: observed.kind,
                };
            return state;
          }).pipe(Effect.provide(providerNeeds())),
        merge: ({ change, repository, number }) =>
          Effect.gen(function* () {
            const link = yield* linkFor(change, repository.repositoryId);
            const record = yield* recordFor(change);
            return yield* mergePr(record, link.originalLocation, number).pipe(
              Effect.mapError((e) => providerError("github", "merge", e)),
            );
          }).pipe(Effect.provide(providerNeeds())),
        /** Loose ends are collected through the issues bridge below, which already covers the
         * pull-request lines the old `looseEnds` contributors produce; returning them here too
         * would list each one twice. */
        outstanding: () => Effect.succeed([]),
      };
    }),
  );

/** What this change's integrations plan to do, planned once and passed around: a plan that
 * could answer differently twice would be two promises about one completion. The included steps
 * are the whole set, in load order (jira before github-issues). */
export const plannedCompletionSteps = (change: ChangeRecord): CompletionStep[] =>
  [planIssueCompletion(change, runtimeConfig()), planIssueClose(change)].filter(
    (step): step is CompletionStep => Boolean(step),
  );

export const issuesLayer = (workspace: WorkspaceShape): Layer.Layer<Issues, never, ChangeRepositories> =>
  Layer.effect(
    Issues,
    Effect.gen(function* () {
      const links = yield* ChangeRepositories;
      const recordFor = (change: CorviChange): Effect.Effect<ChangeRecord, ProviderError> =>
        readChangeRecordFor("issues", links, change);

      return {
        plan: (change) =>
          Effect.gen(function* () {
            const record = yield* recordFor(change);
            return plannedCompletionSteps(record).map((step) => ({
              id: step.id,
              label: step.label,
              state: "waiting" as const,
            }));
          }),
        run: ({ change, stepId }) =>
          Effect.gen(function* () {
            const record = yield* recordFor(change);
            if (stepId === "jira") {
              yield* moveIssueOnComplete(record).pipe(
                Effect.provide(capabilitiesLayer(workspace, "jira")),
                Effect.mapError((error) => providerError("jira", "complete", error)),
              );
              return undefined;
            }
            if (stepId === "github-issues") {
              return yield* closeIssueOnComplete(record).pipe(
                Effect.provide(capabilitiesLayer(workspace, "github-issues")),
                Effect.mapError((error) => providerError("github-issues", "complete", error)),
              );
            }
            return undefined;
          }),
        current: (change) =>
          Effect.gen(function* () {
            const record = yield* recordFor(change);
            // Pull-request lines first, as the github extension loaded before jira.
            const pullRequests = yield* prLooseEnds(record).pipe(
              Effect.provide(capabilitiesLayer(workspace, "github")),
            );
            return [...pullRequests, ...jiraLooseEnds(record)];
          }),
      };
    }),
  );

export const terminalSessionsLayer: Layer.Layer<TerminalSessions> = Layer.succeed(TerminalSessions, {
  stop: (changeId) =>
    // Every terminal is a host session now (interactive shells, action runs and subagents), so
    // one stop ends them all; a completed change keeps no shell running.
    Effect.tryPromise({
      try: () => stopHostTerminals(changeOwner(changeId)),
      catch: (error) => new TerminalError({ changeId, message: messageOf(error), cause: error }),
    }),
});

/** The repositories capability over the native link store, without the lifecycle services. */
export const repositoriesLayer = (
  roots: readonly RootPair[],
): Layer.Layer<Repositories | ChangeRepositories> =>
  Layer.merge(changesNodeLayer.pipe(Layer.provide(storeLayer({ roots }))), repositoriesOverShell);

/** The checkout workflow over the native store and the real Git adapter: no provider ports are
 * needed, because its provisioning is all concrete checkouts. */
export const changeWorkLayer = (
  roots: readonly RootPair[],
  options: { readonly progress?: Layer.Layer<OperationProgress> } = {},
): Layer.Layer<ChangeWork> =>
  changeWorkCapabilityLayer.pipe(
    Layer.provide(changesNodeLayer),
    Layer.provide(storeLayer({ roots })),
    Layer.provide(repositoriesOverShell),
    Layer.provide(options.progress ?? progressLayer({ roots })),
  );

/** Shelving over the native store and shelf files and the real Git adapter. */
export const changeShelvesLayer = (roots: readonly RootPair[]): Layer.Layer<ChangeShelves> =>
  changeShelvesWorkflowLayer.pipe(
    Layer.provide(changesNodeLayer),
    Layer.provide(storeLayer({ roots })),
    Layer.provide(repositoriesOverShell),
    Layer.provide(shelvesLayer({ roots })),
  );

/** The agents' own session stores, where their own environment puts them: pi's session roots
 * (`PI_CODING_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR`, its `sessionDir` setting), Claude Code's
 * `projects/` (`CLAUDE_CONFIG_DIR`, default `~/.claude`, and the selected Omarchy account's), and
 * opencode only when it has a database (`OPENCODE_DB`) to ask. Resolved when the layer is built, so a
 * settings change of the agent's applies to the next archive. */
export const agentTranscriptsLayer: Layer.Layer<AgentTranscripts> = Layer.unwrap(
  Effect.gen(function* () {
    const roots = yield* piSessionRoots();
    const opencode = yield* opencodeIfUsed();
    // Asked with the environment a pane's claude gets, as the trust for its directory is
    // (`harnesses/server/claudeTrust.ts`).
    const launchEnv = childEnv(process.env);
    const claudeRoots = yield* claudeProjectsRoots(launchEnv).pipe(
      Effect.catchTag("ClaudeAccountError", (error) =>
        Effect.sync(() => {
          console.error(`could not look up claude's account for its transcripts: ${error.message}`);
          return [claudeProjectsRoot(launchEnv)];
        }),
      ),
    );
    return transcriptsLayer({
      piSessionRoots: roots,
      ...(opencode ? { opencode } : {}),
      claudeProjectsRoots: claudeRoots,
    });
  }),
);

/** The lifecycle over the native store, the real Git adapter, and the cutover adapters. */
export const lifecycleLayer = (
  workspace: WorkspaceShape,
  roots: readonly RootPair[],
  options: { readonly progress?: Layer.Layer<OperationProgress> } = {},
): Layer.Layer<ChangeLifecycle> =>
  changeLifecycleLayer.pipe(
    Layer.provide(pullRequestsLayer()),
    Layer.provide(issuesLayer(workspace)),
    Layer.provide(terminalSessionsLayer),
    Layer.provide(changeShelvesLayer(roots)),
    Layer.provide(agentTranscriptsLayer),
    Layer.provide(changesNodeLayer),
    Layer.provide(storeLayer({ roots })),
    Layer.provide(repositoriesOverShell),
    Layer.provide(options.progress ?? progressLayer({ roots })),
  );
