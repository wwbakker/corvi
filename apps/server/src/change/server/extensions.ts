/** Before a change's checkout goes: Corvi's global agent extension links that point into it.
 *
 * Installing the extensions from a change's worktree (the app's worktree switch, or a hand-run
 * `bun run extension:install:*`) leaves agy's and opencode's plugin links pointing into the change
 * directory. Completing or cancelling the change — or removing that repository from it — removes
 * the worktree, and every agy or opencode started afterwards runs without Corvi's plugin: its
 * subagent turns never settle. So the links are repointed at the checkout the app runs from first,
 * with the same command the app update uses. A development instance does not own the user's
 * links: it only says what will dangle. */
import { Effect } from "effect";

import { HARNESSES } from "../../harnesses/registry.ts";
import { extensionsLinkedInto, resolvesWithin, type GlobalExtensionName } from "@corvi/agents/node";
import { BadRequestError, type CliError } from "@corvi/contracts/errors";
import type { Change } from "@corvi/changes/record";

import { installExtensionCommand } from "../../app-update/extensions.ts";
import { runtimeAgentExtensions, type AgentExtensions } from "../../capabilities/runtime.ts";
import { shOrThrow } from "../../capabilities/shell.ts";
import { changeDir } from "./store.ts";

const LIMITS = { timeoutSeconds: 60 } as const;

/** "Corvi's <harness> extension link points" or "… links point", for one or more. */
const linksPhrase = (linked: readonly GlobalExtensionName[]): string =>
  `Corvi's ${linked.join(" and ")} extension ${linked.length === 1 ? "link points" : "links point"}`;

/** Repoint each link into `directory` at `extensions.appRoot`, or, when this process may not,
 * say what will dangle. Returns the sentences for the result's notes. Refuses when the app itself
 * runs from inside `directory`: there is no checkout left to point at. */
export const preserveExtensionLinks = (
  extensions: AgentExtensions | undefined,
  directory: string,
  run: (command: readonly string[], cwd: string) => Effect.Effect<unknown, CliError> = (command, cwd) =>
    shOrThrow(command, cwd, LIMITS),
): Effect.Effect<readonly string[], BadRequestError> =>
  Effect.gen(function* () {
    if (extensions === undefined) return [];
    const linked = yield* extensionsLinkedInto(HARNESSES.globalExtensions, extensions.dirs, directory);
    if (linked.length === 0) return [];
    if (!extensions.repoint)
      return [
        `${linksPhrase(linked)} into ${directory} and will dangle once it is removed: run ` +
          linked.map((name) => `\`bun run extension:install:${name}\``).join(" and ") +
          " from another checkout",
      ];
    if (yield* resolvesWithin(directory, extensions.appRoot))
      return yield* new BadRequestError({
        message:
          `Corvi runs from ${directory}, and ${linksPhrase(linked)} into it: ` +
          "switch the app to another checkout first",
      });
    const notes: string[] = [];
    for (const name of linked) {
      yield* run(installExtensionCommand(name, extensions.dirs), extensions.appRoot).pipe(
        Effect.mapError(
          (error) =>
            new BadRequestError({
              message: `could not repoint Corvi's ${name} extension away from ${directory}: ${error.message}`,
            }),
        ),
      );
      notes.push(`repointed Corvi's ${name} extension at ${extensions.appRoot}`);
    }
    return notes;
  });

/** The links of this process's extensions that point into `change`'s directory, preserved. */
export const preserveChangeExtensionLinks = (
  change: Change,
): Effect.Effect<readonly string[], BadRequestError> =>
  preserveExtensionLinks(runtimeAgentExtensions(), changeDir(change));

/** The links of this process's extensions that point into one checkout, preserved before it is
 * removed from a change that goes on. */
export const preserveCheckoutExtensionLinks = (
  checkout: string,
): Effect.Effect<readonly string[], BadRequestError> =>
  preserveExtensionLinks(runtimeAgentExtensions(), checkout);
