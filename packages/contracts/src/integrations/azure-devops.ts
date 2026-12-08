/**
 * The azure-devops extension's shared wire vocabulary: what the server's pages and routes serve,
 * and what the browser decodes. The schemas are the one statement of the shapes; the types are
 * derived from them, so the two halves cannot drift.
 */
import { Schema } from "effect";

import { WidgetStateSchema } from "../api.ts";

/** One environment's state: deployed, deploying, or the last attempt failed. */
export const DeployedSchema = Schema.Struct({
  environment: Schema.String,
  version: Schema.optional(Schema.String),
  /** When that deploy finished, or started if it is still going. */
  at: Schema.optional(Schema.String),
  /** Green when it is deployed, amber while it is deploying, red when the last attempt failed. */
  state: WidgetStateSchema,
  detail: Schema.String,
  url: Schema.optional(Schema.String),
  /** Only a deploying environment has one: the recent typical duration of the pipeline deploying
   * it, the same number the deploy dialog's progress bar draws. */
  expectedMs: Schema.optional(Schema.Number),
});
export type Deployed = typeof DeployedSchema.Type;

/** One service's row: its pipelines. What its environments hold is a read of its own
 * ({@link ServiceDeploymentsSchema}), so one slow pipeline cannot hold up the table. */
export const ServiceSchema = Schema.Struct({
  /** What the pipelines call it: `example-service`. */
  name: Schema.String,
  pipeline: Schema.Struct({ id: Schema.Number, name: Schema.String }),
  /** The build pipeline this deploys, when there is one by the expected name. */
  build: Schema.optional(Schema.Struct({ id: Schema.Number, name: Schema.String })),
});
export type Service = typeof ServiceSchema.Type;

/** Which Azure DevOps a page was read from. */
export const AzureTargetSchema = Schema.Struct({ organization: Schema.String, project: Schema.String });
export type AzureTarget = typeof AzureTargetSchema.Type;

/** The page's read: the services and the environment columns, or why there are none. */
export const ServicesResponseSchema = Schema.Struct({
  services: Schema.Array(ServiceSchema),
  /** In the order they are deployed to, which is the order of the columns. */
  environments: Schema.Array(Schema.String),
  /** Where the services were read, when it is known: a deploy from this page names it, so it
   * cannot land somewhere else if the default changes while the page is open. */
  target: Schema.optional(AzureTargetSchema),
  error: Schema.optional(Schema.String),
});
export type ServicesResponse = typeof ServicesResponseSchema.Type;

/** What a deploy is aimed at, as the page that offered it read it: the organisation, the project
 * and the deploy pipeline. The server refuses a deploy whose live answer differs. */
export const DeployTargetSchema = Schema.Struct({
  organization: Schema.String,
  project: Schema.String,
  pipelineId: Schema.Number,
});
export type DeployTarget = typeof DeployTargetSchema.Type;

/** One row's read: where each environment of one service stands, in column order. */
export const ServiceDeploymentsSchema = Schema.Struct({
  environments: Schema.Array(DeployedSchema),
});
export type ServiceDeployments = typeof ServiceDeploymentsSchema.Type;

/** A finished build whose version is known, placed in the order its pipeline ran it. */
export const KnownBuildSchema = Schema.Struct({
  runId: Schema.Number,
  version: Schema.String,
});
export type KnownBuild = typeof KnownBuildSchema.Type;

/**
 * The newest build of a service on its build pipeline's default branch: what an environment
 * holding something older is missing.
 */
export const MainBuildSchema = Schema.Struct({
  runId: Schema.Number,
  version: Schema.String,
  /** The default branch it was built from, stripped of `refs/heads/`: `main`. */
  branch: Schema.String,
  finishedAt: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
});
export type MainBuild = typeof MainBuildSchema.Type;

/** One row's newest default-branch build, and the recent builds an unrecognised version can be
 * placed against. `newest` is absent when there is none to offer: no build pipeline, no default
 * branch, or no successful build that printed a version. */
export const MainBuildResponseSchema = Schema.Struct({
  newest: Schema.optional(MainBuildSchema),
  /** Only filled when some environment's version cannot be ordered against `newest`'s by the
   * versions alone ({@link orderedByVersion}): reading a build's version means reading its logs,
   * which is not paid for without a reason. */
  known: Schema.Array(KnownBuildSchema),
});
export type MainBuildResponse = typeof MainBuildResponseSchema.Type;

/** A build that produced something deployable: what it was called, and what it made. */
export const BuildableSchema = Schema.Struct({
  runId: Schema.Number,
  buildNumber: Schema.String,
  /** Undefined while the build is still running: the version is scraped from its logs, which do
   * not exist yet. */
  version: Schema.optional(Schema.String),
  branch: Schema.String,
  finishedAt: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  /** Where this version already is, so a version you are about to deploy says so first. */
  deployedTo: Schema.mutable(Schema.Array(Schema.String)),
  /** Still building: shown so a deploy in progress does not look like it fell off the list, but
   * not something you can pick — there is no version yet to deploy. */
  running: Schema.optional(Schema.Boolean),
  startedAt: Schema.optional(Schema.String),
  /** The recent typical duration for this pipeline, for the same progress bar the GitHub card
   * draws. */
  expectedMs: Schema.optional(Schema.Number),
});
export type Buildable = typeof BuildableSchema.Type;

/**
 * The refs a deploy pipeline can be run from: the branches of the repository its own definition
 * lives in, and the branch it runs on when nobody chooses one. The dialog offers them as the
 * pipeline's version — a pipeline update, or a temporary parameter change that will never be
 * merged, is run from a branch rather than from the default.
 */
export const BranchesResponseSchema = Schema.Struct({
  /** As the pipeline records it, stripped of `refs/heads/`: `main`. Absent when the definition
   * does not say, in which case there is still a default, just not a name for it. */
  default: Schema.optional(Schema.String),
  branches: Schema.mutable(Schema.Array(Schema.String)),
  /** Why there is nothing to choose from, when the list could not be read: the dialog then takes a
   * typed branch instead of offering a choice it does not have. */
  error: Schema.optional(Schema.String),
});
export type BranchesResponse = typeof BranchesResponseSchema.Type;

/**
 * Naming conventions for deploy pipelines, shared between the backend (which reads Azure DevOps)
 * and the browser (which decides what to offer on the page) — the same server/browser divide as
 * `branchFor`.
 *
 * Deliberately its own section rather than living in the deployments implementation: that module
 * calls out to the `az` CLI and pulls in the rest of the backend with it, which has no business
 * in a browser bundle. A convention that both sides need to agree on cannot live somewhere only
 * one of them can import.
 */

/** `*-app` pipelines build and deploy to the first environment on every merge, on their own —
 * there is no separate build pipeline, and no button that offers to deploy them manually. */
export const autoDeployedApp = (service: string): boolean => service.endsWith("-app");

/**
 * The version formats whose order is in the version itself: a build date with a counter
 * (`20260818.4`), or a build date and time with the commit (`20261201_145352_119a132`). Each
 * gives the parts to compare, most significant first; two versions are only ordered by this when
 * they are of the same format.
 */
const ORDERED_VERSION_FORMATS: readonly { readonly pattern: RegExp; readonly parts: readonly number[] }[] = [
  { pattern: /^(\d{8})\.(\d+)$/, parts: [1, 2] },
  { pattern: /^(\d{8})_(\d{6})_[0-9a-f]+$/, parts: [1, 2] },
];

/** Which of the ordered formats a version is in, and its parts in that format. */
function orderedParts(
  version: string,
): { readonly format: number; readonly parts: readonly number[] } | undefined {
  for (const [format, { pattern, parts }] of ORDERED_VERSION_FORMATS.entries()) {
    const match = pattern.exec(version);
    if (match) return { format, parts: parts.map((group) => Number(match[group])) };
  }
  return undefined;
}

/** Whether two versions are ordered by the versions alone: both in the same dated format. When
 * they are not, only the runs that built them can order them — the server's reason to read the
 * logs of more builds. */
export function orderedByVersion(version: string, than: string): boolean {
  const mine = orderedParts(version);
  const theirs = orderedParts(than);
  return mine !== undefined && theirs !== undefined && mine.format === theirs.format;
}

/** `version`'s place against `than`: before it, after it, or not knowable from what is
 * at hand. */
type VersionOrder = "older" | "newer" | "unknown";

function compareByVersion(version: string, than: string): VersionOrder {
  const mine = orderedParts(version)?.parts ?? [];
  const theirs = orderedParts(than)?.parts ?? [];
  for (const [index, part] of mine.entries()) {
    const other = theirs[index] ?? 0;
    if (part !== other) return part < other ? "older" : "newer";
  }
  // Same date and time, different commit: two builds of one moment are not ordered by their hash.
  return "unknown";
}

/** `version`'s place against the build run `thanRun`, by the runs that built it. A tag several
 * runs printed, on both sides of `thanRun`, is not placed: either answer would be a guess. */
function compareByRun(version: string, thanRun: number, known: readonly KnownBuild[]): VersionOrder {
  const runs = known.filter((build) => build.version === version).map((build) => build.runId);
  if (runs.length === 0) return "unknown";
  if (runs.every((run) => run < thanRun)) return "older";
  if (runs.every((run) => run > thanRun)) return "newer";
  return "unknown";
}

/**
 * Where an environment stands against its service's newest default-branch build: `behind` is the
 * "New" label, and the rest say why there is none.
 *
 * - `behind` / `current` / `ahead`: older than, the same as, or newer than main's newest build.
 *   Where the version came from does not matter: a branch build newer than main's is `ahead`.
 * - `unknown`: neither the versions nor the runs that built them order the two. A label that
 *   guesses is one nobody can trust, so this is no label either.
 * - `nothing`: nothing to compare — the environment holds no version, or main has no build.
 *
 * The version compared is the one the environment holds or is getting — `Deployed.version`
 * already says that for a failed deploy (what is still running) and a deploying one (what is
 * coming).
 */
export type MainComparison = "behind" | "current" | "ahead" | "unknown" | "nothing";

export function comparedWithMain(deployed: Deployed, main: MainBuildResponse): MainComparison {
  const { newest, known } = main;
  if (!deployed.version || !newest) return "nothing";
  if (deployed.version === newest.version) return "current";
  const order = orderedByVersion(deployed.version, newest.version)
    ? compareByVersion(deployed.version, newest.version)
    : // Not readable from the versions themselves: the build pipeline's run ids are its order.
      compareByRun(deployed.version, newest.runId, known);
  return order === "older" ? "behind" : order === "newer" ? "ahead" : "unknown";
}
