/** What the repository operations share: finding the repository a directory is in, and mapping a git failure to the checkout error the caller reads. */
import { Effect } from "effect";

import { AbsolutePath } from "@corvi/contracts/paths";
import * as Git from "./git.ts";
import { CheckoutError, NotARepository, mapGitError } from "./repositories-model.ts";

/** The repository `directory` is in; a directory outside any is `NotARepository`. */
export const discoverIn = (
  git: Git.Interface,
): ((
  directory: AbsolutePath,
  operation: CheckoutError["operation"],
) => Effect.Effect<Git.Repository, CheckoutError | NotARepository>) =>
  Effect.fn("Repositories.discover")(function* (
    directory: AbsolutePath,
    operation: CheckoutError["operation"],
  ) {
    const repository = yield* mapGitError(git.repo.discover(directory), {
      directory,
      operation,
      message: "could not read the repository",
    });
    if (!repository) return yield* new NotARepository({ directory });
    return repository;
  });

export const inspect = <A>(
  effect: Effect.Effect<A, Git.OperationError>,
  directory: AbsolutePath,
  operation: CheckoutError["operation"] = "inspect",
): Effect.Effect<A, CheckoutError> =>
  mapGitError(effect, { directory, operation, message: "could not read the checkout" });

export const operating = <A>(
  effect: Effect.Effect<A, Git.OperationError>,
  directory: AbsolutePath,
  operation: "capture" | "discard" | "apply",
): Effect.Effect<A, CheckoutError> => mapGitError(effect, { directory, operation });

/** A git refusal in its own words: the operation's message is what the caller shows. */
export const said = <A>(
  effect: Effect.Effect<A, Git.OperationError>,
  directory: AbsolutePath,
  operation: CheckoutError["operation"],
): Effect.Effect<A, CheckoutError> => mapGitError(effect, { directory, operation, exitCode: true });
