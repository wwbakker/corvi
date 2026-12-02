/**
 * The single `Repositories` capability layer over Corvi's `Shell` seam (or direct node spawner
 * when no `Shell` is in context), plus thin read helpers for server callers.
 */
import { Effect, Layer, Option } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import { Workspace } from "@corvi/contracts/workspace";
import {
  Repositories,
  layer as repositoriesCapabilityLayer,
  type CheckoutError,
  type ExistingBranch,
  type RemovalAssessment,
} from "@corvi/repositories";
import { Command, CommandError, gitLayer, nodeCommand } from "@corvi/repositories/node";
import { Shell } from "@corvi/shell";
import { workspaceById } from "../workspace/server/index.ts";

/** Git commands through the app's `Shell` when one is in context (tests script it, hosts may
 * provide it) and through the direct spawner otherwise. */
const shellCommandLayer: Layer.Layer<Command> = Layer.effect(
  Command,
  Effect.gen(function* () {
    const shell = yield* Effect.serviceOption(Shell);
    const workspace = yield* Effect.serviceOption(Workspace);
    return {
      run: (input) => {
        if (Option.isNone(shell)) return nodeCommand.run(input);
        const run = shell.value.run([input.program, ...input.args], { cwd: input.cwd });
        const withWorkspace = Effect.provideService(
          run,
          Workspace,
          Option.isSome(workspace) ? workspace.value : workspaceById(undefined),
        );
        return withWorkspace.pipe(
          Effect.map((result) => ({
            exitCode: result.code,
            stdout: result.stdout,
            stderr: result.stderr,
          })),
          Effect.mapError(
            (cause) => new CommandError({ program: input.program, message: cause.message, cause }),
          ),
        );
      },
    };
  }),
);

/** The repositories capability over the real Git adapter, whose commands honour the `Shell` seam. */
export const repositoriesOverShell: Layer.Layer<Repositories> = repositoriesCapabilityLayer.pipe(
  Layer.provide(gitLayer),
  Layer.provide(shellCommandLayer),
);

/** Read-only branch resolution. Unavailable or conflicting metadata returns undefined. */
export const existingBranch = (repo: string, name: string): Effect.Effect<ExistingBranch | undefined> =>
  Effect.flatMap(Repositories, (repositories) =>
    repositories.resolveExistingBranch(AbsolutePath.make(repo), name),
  ).pipe(
    Effect.provide(repositoriesOverShell),
    Effect.orElseSucceed(() => undefined),
  );

/** What removing the checkout at `path` would destroy (`Repositories.assessRemoval`). A location
 * that is no longer a repository holds nothing to lose. */
export const removalSafety = (
  path: string,
  branch: string | undefined,
): Effect.Effect<RemovalAssessment, CheckoutError> =>
  Effect.flatMap(Repositories, (repositories) =>
    repositories.assessRemoval({
      worktree: AbsolutePath.make(path),
      ...(branch === undefined ? {} : { branch }),
    }),
  ).pipe(
    Effect.catchTag("NotARepository", () => Effect.succeed({ _tag: "Safe" } satisfies RemovalAssessment)),
    Effect.provide(repositoriesOverShell),
  );
