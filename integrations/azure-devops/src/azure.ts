import { Effect, Schema } from "effect";
import type { Config } from "@corvi/configuration/config";
import { Cache, Settings, Shell, Workspace } from "@corvi/contracts/capabilities";
import { CliError, DecodeError } from "@corvi/contracts/errors";
import { bagString, resolveSetting } from "@corvi/configuration/settings";
import { AZURE_ENV } from "./env.ts";

/**
 * Which Azure DevOps this workspace means, read through the contract.
 *
 * The chain, stated once: the declared environment variables (CORVI_AZURE_ORG /
 * CORVI_AZURE_PROJECT) win at every scope; then the per-workspace settings bag
 * (`settings.extensionSettings.azure-devops`, what the settings page writes); then the global
 * bag; and finally whatever `az devops configure` holds, reached through `azFor` when this
 * answers empty.
 */

export type AzureSite = { organization: string; project: string };

/** A workspace's own azure-devops bag, as much of it as these reads need. */
type WorkspaceSource = {
  settings?: { extensionSettings?: Record<string, Record<string, string | string[]>> };
};

/**
 * Azure DevOps for this workspace: the declared environment variables first, then the
 * per-workspace bag, then the global one. Empty answers are what `azFor` falls back from to
 * `az devops configure`.
 */
// Pure and synchronous: nothing for an Effect to wrap.
export function azureOf(workspace: WorkspaceSource, settings: Config): AzureSite {
  const own = workspace.settings?.extensionSettings?.["azure-devops"];
  const global = settings.extensionSettings?.["azure-devops"];
  const at = (variable: string, key: string): string =>
    resolveSetting({
      env: variable,
      workspace: bagString(own, key),
      global: bagString(global, key),
      fallback: "",
    });
  return {
    organization: at(AZURE_ENV.organization, "organization"),
    project: at(AZURE_ENV.project, "project"),
  };
}

/** The organisation and project every workspace falls back to: the global settings bag, then
 * its declared environment variables, then whatever `az devops configure` holds (azDefaults
 * below). */
const globalAzure = (settings: Config): AzureSite => azureOf({}, settings);

/** The organisation and project `az devops configure` holds, under the settings that beat it;
 * `error` says why the CLI could not be read, when it could not. */
export type AzDefaults = { organization?: string; project?: string; error?: string };

/** Organisation and project default to whatever `az devops configure` already holds, so the
 * Azure CLI stays the single place this is configured. Cached per workspace, since a workspace's
 * `env` can point `az` at a configuration of its own (`AZURE_CONFIG_DIR`). Tests reset it with
 * `clearCache`, like every other cached answer. A failed `az` call is not cached: this answer
 * then holds only the settings and the reason, and the next call asks the CLI again. */
export const azDefaults = (): Effect.Effect<AzDefaults, never, Shell | Workspace | Cache | Settings> =>
  readDefaults(false);

/** {@link azDefaults}, read now (`live`) or from the cache. */
const readDefaults = (
  live: boolean,
): Effect.Effect<AzDefaults, never, Shell | Workspace | Cache | Settings> =>
  Effect.gen(function* () {
    const cache = yield* Cache;
    const settings = yield* Settings;
    const workspace = yield* Workspace;
    const key = `az:cli-defaults:${workspace.id}`;
    return yield* (
      live ? cache.revalidate(key, loadDefaults()) : cache.swr(key, 5 * 60_000, loadDefaults())
    ).pipe(
      Effect.catchTag("CliError", (failed) =>
        Effect.succeed({ ...definedOnly(globalAzure(settings)), error: failed.message }),
      ),
    );
  });

const definedOnly = (site: AzureSite): { organization?: string; project?: string } => ({
  ...(site.organization ? { organization: site.organization } : {}),
  ...(site.project ? { project: site.project } : {}),
});

const loadDefaults = (): Effect.Effect<
  { organization?: string; project?: string },
  CliError,
  Shell | Workspace | Settings
> =>
  Effect.gen(function* () {
    const stdout = yield* azRun(["az", "devops", "configure", "-l"]);
    // The whole rest of the line: a project can be called "Client Portal".
    const read = (key: string): string | undefined =>
      new RegExp(`^${key}[ \\t]*=[ \\t]*(.*)$`, "m").exec(stdout)?.[1]?.trim() || undefined;
    const global = globalAzure(yield* Settings);
    // The configuration chain's end: the azure-devops settings (environment variable, then the
    // bag), then what the CLI itself holds.
    return {
      organization: global.organization || read("organization"),
      project: global.project || read("project"),
    };
  });

/**
 * Which Azure DevOps this workspace means, and how to say so on a command line.
 *
 * `az` has one configured default organisation and project, which is fine until a second client
 * turns up. A workspace that names its own gets them passed explicitly; one that does not falls
 * back to `az devops configure`.
 *
 * The key namespaces the cache by workspace and by the organisation and project it resolved to:
 * two organisations answering the same question differently is exactly the bug this prevents,
 * and that includes one workspace before and after its settings name another project — a read
 * still in flight across that save must not file its answer under the new project.
 */
export type Az = {
  key: string;
  args: string[];
  organization?: string;
  project?: string;
  /** Why `az devops configure` could not be read, when the settings left the organisation or the
   * project to it and it is still missing: said instead of "nothing configured". */
  unresolved?: string;
};

type AzWorkspace = {
  id: string;
  settings?: { extensionSettings?: Record<string, Record<string, string | string[]>> };
  azure?: unknown;
};

export const azFor = (
  workspace: AzWorkspace,
): Effect.Effect<Az, never, Shell | Workspace | Cache | Settings> => resolveAz(workspace, false);

/** {@link azFor} for a decision: what the settings leave to `az devops configure` is read now, so
 * a default changed since the last look cannot send a deploy to the project it used to name. */
export const azForNow = (
  workspace: AzWorkspace,
): Effect.Effect<Az, never, Shell | Workspace | Cache | Settings> => resolveAz(workspace, true);

const resolveAz = (
  workspace: AzWorkspace,
  live: boolean,
): Effect.Effect<Az, never, Shell | Workspace | Cache | Settings> =>
  Effect.gen(function* () {
    const settings = yield* Settings;
    const own = azureOf(workspace, settings);
    // A workspace that names both has nothing to ask the CLI.
    const fallback: AzDefaults = own.organization && own.project ? {} : yield* readDefaults(live);
    const organization = own.organization || fallback.organization;
    const project = own.project || fallback.project;
    return {
      ...(fallback.error !== undefined && (!organization || !project) ? { unresolved: fallback.error } : {}),
      key: `${workspace.id}@${organization ?? ""}/${project ?? ""}`,
      args: [
        ...(organization ? ["--organization", organization] : []),
        ...(project ? ["--project", project] : []),
      ],
      organization,
      project,
    };
  });

/**
 * One `az` call whose failure is a failure: its stdout, or a `CliError` whose message is what
 * `az` said, in one line.
 *
 * A read that is cached must fail on a non-zero exit rather than answer empty: the cache keeps
 * the last good answer only when the work fails, and an expired login answering "no pipelines"
 * would otherwise be kept — and restored after a restart — as if Azure DevOps had said so.
 */
export const azRun = (cmd: readonly string[]): Effect.Effect<string, CliError, Shell | Workspace> =>
  Effect.gen(function* () {
    const shell = yield* Shell;
    const failed = (stderr: string, exitCode: number): CliError =>
      new CliError({
        tool: cmd[0] ?? "",
        command: cmd.join(" "),
        stderr,
        exitCode,
        message: `${subcommandOf(cmd)} failed: ${firstLine(stderr) || `exit code ${exitCode}`}`,
      });
    // The one failure `run` raises is a timeout, which says so in its stderr.
    const result = yield* shell
      .run(cmd)
      .pipe(Effect.mapError((e) => failed(e.stderr || e.message, e.exitCode)));
    if (result.code !== 0) return yield* Effect.fail(failed(result.stderr || result.stdout, result.code));
    return result.stdout;
  });

/** Why an `az` read has no answer: the call failed, or it answered something that is not the JSON
 * asked for. Either way there is nothing to cache, and the message says which. */
export type AzFailure = CliError | DecodeError;

/**
 * One `az … -o json` read: {@link azRun}, decoded through the schema.
 *
 * Output that is not the JSON asked for fails rather than reading as `empty`: an answer this code
 * cannot read is not an empty project. Printing nothing at all is the one tolerated case — it
 * answers `empty` — because that is the CLI's own way of saying there is nothing.
 */
export const azJson = <T>(
  cmd: readonly string[],
  schema: Schema.Codec<T, unknown>,
  empty: NoInfer<T>,
): Effect.Effect<T, AzFailure, Shell | Workspace> =>
  Effect.flatMap(azRun(cmd), (stdout) =>
    stdout.trim()
      ? Effect.mapError(
          Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(stdout),
          () =>
            new DecodeError({
              source: "cli",
              message: `${subcommandOf(cmd)} answered something unreadable: ${firstLine(stdout).slice(0, 120)}`,
            }),
        )
      : Effect.succeed(empty),
  );

/** The command without its options: `az pipelines runs list`, not the organisation and project,
 * which are noise in a banner. */
const subcommandOf = (cmd: readonly string[]): string => {
  const firstOption = cmd.findIndex((word) => word.startsWith("-"));
  return (firstOption === -1 ? cmd : cmd.slice(0, firstOption)).join(" ");
};

const firstLine = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean) ?? "";
