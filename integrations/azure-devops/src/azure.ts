import { Effect, Schema } from "effect";
import { shOrThrow } from "@corvi/shell/cli";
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

/** Organisation and project default to whatever `az devops configure` already holds, so the
 * Azure CLI stays the single place this is configured. Shared per process through the cache,
 * keyed without a workspace: every workspace falls back to the same CLI configuration. Tests
 * reset it with `clearCache`, like every other cached answer. A failed `az` call is not cached:
 * this answer then holds only the settings, and the next call asks the CLI again. */

export const azDefaults = (): Effect.Effect<
  { organization?: string; project?: string },
  never,
  Shell | Workspace | Cache | Settings
> =>
  Effect.gen(function* () {
    const cache = yield* Cache;
    const settings = yield* Settings;
    return yield* cache
      .swr("az:cli-defaults", 5 * 60_000, loadDefaults())
      .pipe(Effect.catchTag("CliError", () => Effect.succeed(definedOnly(globalAzure(settings)))));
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
    const read = (key: string): string | undefined =>
      new RegExp(`^${key}\\s*=\\s*(\\S+)`, "m").exec(stdout)?.[1];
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
export type Az = { key: string; args: string[]; organization?: string; project?: string };

export const azFor = (workspace: {
  id: string;
  settings?: { extensionSettings?: Record<string, Record<string, string | string[]>> };
  azure?: unknown;
}): Effect.Effect<Az, never, Shell | Workspace | Cache | Settings> =>
  Effect.gen(function* () {
    const settings = yield* Settings;
    const own = azureOf(workspace, settings);
    const fallback = yield* azDefaults();
    const organization = own.organization || fallback.organization;
    const project = own.project || fallback.project;
    return {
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
export const azRun = (cmd: readonly string[]): Effect.Effect<string, CliError> =>
  Effect.mapError(
    shOrThrow(cmd),
    (failed) =>
      new CliError({
        tool: failed.tool,
        command: failed.command,
        stderr: failed.stderr,
        exitCode: failed.exitCode,
        message: `${subcommandOf(cmd)} failed: ${firstLine(failed.stderr) || `exit code ${failed.exitCode}`}`,
      }),
  );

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
export const azJson = <S extends Schema.Constraint, B extends Schema.Schema.Type<S>>(
  cmd: readonly string[],
  schema: S,
  empty: B,
): Effect.Effect<B, AzFailure> =>
  Effect.flatMap(azRun(cmd), (stdout) =>
    stdout.trim()
      ? Effect.mapError(
          // JSON.parse produces mutable arrays at runtime; Schema's readonly type is tightened back
          // to `empty`'s here, as `cliJson` does.
          Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(stdout) as Effect.Effect<B, unknown>,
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
