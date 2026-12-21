/**
 * How the application runs CLIs: the node shell from `@corvi/shell/node` with the policies
 * this app owns — the product's environment variables, the child-environment scrub
 * (apps/server/src/capabilities/env.ts), the timeout and the concurrency limit — plus the helpers the
 * core reads.
 *
 * `sh` is the convenience every caller uses: a `Shell` service in context wins (that is what
 * lets a test script every command the core runs), and with none it runs the same node shell
 * directly, so startup and cache code keep working outside a request. The environment comes
 * from the `Workspace` tag at run time; outside a request it adds nothing.
 */
import { homedir } from "node:os";
import { Effect } from "effect";

import { CliError } from "@corvi/contracts/errors";
import type { Workspace as WorkspaceConfig } from "@corvi/configuration/config";
import { type ShellResult } from "@corvi/shell";
import { shOrThrowWith, withShell, type ShellLimits } from "@corvi/shell/cli";
import { makeNodeShell, type TraceEntry } from "@corvi/shell/node";
import { childEnv } from "./env.ts";
import { settingsOf } from "../workspace/server/workspaces.ts";
import { env } from "@corvi/configuration/node";
import { remotePlaceOf, runOnHome, type RemotePlace } from "../workers/server/homes.ts";

export type { ShellResult };

/** Calls, and what they cost, when CORVI_TRACE is set. The dashboard's cost is almost entirely
 * these processes, and which of them is expensive is not something to guess at. */
export const trace = new Map<string, TraceEntry>();

/** Seconds a CLI may run before it is killed. A hung `az` fails with a `CliError` naming the
 * command rather than hanging the server forever. `CORVI_CLI_TIMEOUT=0` disables the timeout
 * entirely. How many CLIs may run at once keeps a single refresh from forking thirty
 * processes (the mechanism is the node shell's gate). */
const nodeShell = makeNodeShell({
  timeoutSeconds: () => {
    const raw = process.env[env("CLI_TIMEOUT")];
    return raw === undefined ? 120 : Number(raw);
  },
  parallel: Number(process.env[env("PARALLEL")] ?? 8),
  environment: (base, extra) => childEnv(base, extra),
  trace,
});

const expand = (value: string): string => (value.startsWith("~") ? homedir() + value.slice(1) : value);

/** What to add to a subprocess's environment: the scope's `env` setting — the global entries
 * and the workspace's own, the workspace's winning per key — `~` expanded, since these are
 * paths in practice — `GH_CONFIG_DIR`, `AZURE_CONFIG_DIR`, `GIT_CONFIG_GLOBAL` — and a shell
 * would have done it. Outside a request only the global entries apply. The workspace comes
 * from the `Workspace` tag (read at run time by `sh` and by the Shell capability's live
 * layer), with the default workspace when the call has none. */
export const envOf = (workspace: WorkspaceConfig | undefined): Record<string, string> => {
  const entries = settingsOf(workspace).env;
  return Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, expand(value)]));
};

/** A command in a clone that is on a worker of another machine runs there (`../workers/server/homes.ts`). */
const onHome = (cmd: readonly string[], place: RemotePlace): Effect.Effect<ShellResult, CliError> =>
  Effect.tryPromise({
    try: () =>
      runOnHome(place, cmd).then(({ exitCode, stdout, stderr }) => ({ code: exitCode, stdout, stderr })),
    catch: (cause) =>
      new CliError({
        message: `${cmd[0] ?? "the command"} could not run where the checkout is: ${cause instanceof Error ? cause.message : String(cause)}`,
        tool: cmd[0] ?? "",
        command: cmd.join(" "),
        stderr: "",
        exitCode: 1,
      }),
  });

/** One CLI call with the environment given explicitly, instead of read from the request
 * scope. This is what the Shell capability's live layer runs, so integration code depends on
 * the service and the `Workspace` tag. `limits` is the caller's own bound, when it named one. */
export const shWithEnv = (
  cmd: readonly string[],
  cwd: string | undefined,
  variables: Record<string, string>,
  limits: ShellLimits | undefined,
): Effect.Effect<ShellResult, CliError> => {
  // A command in a clone that is on a worker of another machine runs there, with that machine's
  // environment: the workspace's variables are this machine's.
  const place = remotePlaceOf(cwd);
  return place === undefined ? nodeShell.run(cmd, { cwd, env: variables, ...limits }) : onHome(cmd, place);
};

/** One CLI call, bounded by the shared semaphore: non-zero exit codes are a successful
 * `ShellResult` — callers branch on `code`; the `CliError` channel is only for a timeout.
 *
 * A `Shell` service in context wins: delegation is what lets a test script every command the
 * core runs. The live Shell layer runs `shWithEnv` (not this), so there is no recursion. The
 * `Workspace` tag read here satisfies that Shell's own `Workspace` requirement — with the
 * default workspace when the call has none, which carries no env, exactly as the direct path.
 * With no Shell in context the call runs the node shell directly, exactly as before, so
 * startup and cache code keep working with none. The tag is read, not required, so this stays
 * runnable where no workspace exists. */
export const sh = withShell((cmd, cwd, workspace, limits) => shWithEnv(cmd, cwd, envOf(workspace), limits));

/** Run and throw on failure, for actions where the user should see what broke: the `CliError`
 * carries the command's stderr. */
export const shOrThrow = (
  cmd: readonly string[],
  cwd?: string,
  limits?: ShellLimits,
): Effect.Effect<string, CliError> => shOrThrowWith(sh, cmd, cwd, limits);
