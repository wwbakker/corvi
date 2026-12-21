import { Effect, Layer } from "effect";
import { Workspace } from "@corvi/contracts/workspace";
import { sh as runCli, type ShellResult } from "../apps/server/src/capabilities/shell.ts";
import { createRuntime, installRuntime } from "../apps/server/src/capabilities/runtime.ts";
import { workspaceById } from "../apps/server/src/workspace/server/index.ts";

/**
 * The Promise-shaped CLI helper the scripts use.
 *
 * The server's `sh` reads its environment from the request's `Workspace` tag and the installed
 * runtime's config; a script has neither, so this is its composition root: it installs a runtime
 * built from the config file for the one call, provides the default workspace, and turns a
 * timed-out CLI into the exit-code shape scripts branch on (a timed-out CLI is exit code 124).
 * The server itself never uses this: its callers run in a request.
 */
export const sh = (cmd: readonly string[], cwd?: string): Promise<ShellResult> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* installRuntime(createRuntime());
        return yield* Effect.provide(
          runCli(cmd, cwd).pipe(
            Effect.catch((e) => Effect.succeed({ code: e.exitCode, stdout: "", stderr: e.stderr })),
          ),
          Layer.succeed(Workspace, workspaceById(undefined)),
        );
      }),
    ),
  );
