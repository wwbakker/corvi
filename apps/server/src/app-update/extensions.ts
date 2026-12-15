/**
 * Which global Corvi agent extensions the user enabled, so an update or a worktree switch can
 * repoint them without installing extensions the user never enabled. A link counts whatever its
 * state — a dangling one was enabled too, and repointing it is the repair. A real file is
 * somebody else's install and is left alone (`scripts/extension.ts` would refuse it anyway).
 */
import { Effect } from "effect";

import { HARNESSES } from "../harnesses/registry.ts";
import {
  extensionDirsEnv,
  extensionLinked,
  inspectGlobalExtension,
  type ExtensionDirs,
  type GlobalExtensionName,
} from "@corvi/agents/node";

export type { ExtensionDirs, GlobalExtensionName };

/** Global agent extensions Corvi linked into `dirs`, working or not. */
export const detectInstalledExtensions = (
  dirs: ExtensionDirs | undefined,
): Effect.Effect<readonly GlobalExtensionName[]> =>
  dirs === undefined
    ? Effect.succeed([])
    : Effect.map(
        Effect.forEach(HARNESSES.globalExtensions, (extension) =>
          Effect.map(inspectGlobalExtension(extension, dirs), (inspection) => ({
            name: extension.name,
            inspection,
          })),
        ),
        (found) => found.filter(({ inspection }) => extensionLinked(inspection)).map(({ name }) => name),
      );

/** The command that installs one global extension from the checkout it runs in, into exactly
 * `dirs`: the directories are passed on the command line (`env`), so the install writes where
 * Corvi looked rather than wherever the server's own environment points. */
export const installExtensionCommand = (
  name: GlobalExtensionName,
  dirs: ExtensionDirs,
): readonly string[] => [
  "env",
  ...Object.entries(extensionDirsEnv(HARNESSES.globalExtensions, dirs)).map(
    ([key, value]) => `${key}=${value}`,
  ),
  "bun",
  "scripts/extension.ts",
  `install:${name}`,
];
