/** Writing one configuration file by reference, where a caller names a file rather than a path:
 * a change's workflow, or one of its steps, saved to the catalogue. The reference is read within
 * the one source asked for: a bare name or path that names a file of the type there replaces that
 * file; one that names none makes a new file; one that names several is refused with them.
 *
 * A new file lands at its identity within the source's root — in Global, inside the kind's own
 * folder (`workflow-steps/plan.step.md`), since Global is those folders. Files are written
 * owner-only, like the config file: one can run anything or brief an agent.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import {
  CONFIG_FILE_LABELS,
  configPathProblem,
  pathForIdentity,
  type ConfigFileType,
} from "@corvi/contracts/config-files";
import { BadRequestError } from "@corvi/contracts/errors";
import { keyOf, parseReference, resolveReference } from "@corvi/markdown/scoped";
import type { Change } from "@corvi/changes/record";
import {
  configSourcesFor,
  globalConfigRoot,
  readRoot,
  workspaceConfigRoot,
  type ConfigSourceRoot,
} from "../../capabilities/configFiles.ts";
import { workspaceOf, workspaces } from "../../workspace/server/index.ts";

/** The Global folder a new file of each type is made in. */
const GLOBAL_FOLDER: Readonly<Record<ConfigFileType, string>> = {
  script: "actions",
  prompt: "actions",
  harness: "harnesses",
  subagent: "subagents",
  step: "workflow-steps",
  workflow: "workflow-templates",
};

/** Where a reference puts a file of `type` in one root: the file it names there, or a new one. */
export type ConfigPlace = {
  /** The path within the root. */
  readonly relative: string;
  /** The identity, and the key a choice stores. */
  readonly id: string;
  readonly key: string;
  /** Whether a file is there already. */
  readonly exists: boolean;
};

const bad = (message: string): BadRequestError => new BadRequestError({ message });

/** A plain identity: segments of a name each, no `..`, nothing hidden, no `:`. */
const identityProblem = (identity: string): string | undefined => {
  if (identity === "") return "name the file";
  const colon = configPathProblem(identity);
  if (colon !== undefined) return colon;
  for (const segment of identity.split("/")) {
    if (segment === "" || segment === "." || segment === "..")
      return `"${identity}" is not a path Corvi can use`;
    if (segment.startsWith(".")) return `"${identity}": a hidden name is not read as configuration`;
  }
  return undefined;
};

/** The place a reference names in `root` for `type`. A prefix is read past: the root is the source. */
export const placeIn = (
  root: ConfigSourceRoot,
  type: ConfigFileType,
  reference: string,
): Effect.Effect<ConfigPlace, BadRequestError> =>
  Effect.gen(function* () {
    const rest = parseReference(reference).rest.replace(/^\/+|\/+$/g, "");
    const problem = identityProblem(rest);
    if (problem !== undefined) return yield* bad(problem);
    const files = (yield* readRoot(root)).filter((file) => file.type === type);
    const match = resolveReference(
      files.map((file) => ({ file, key: keyOf(file.source, file.origin, file.id) })),
      rest,
    );
    if (match.kind === "ambiguous") {
      return yield* bad(
        `"${rest}" names several ${CONFIG_FILE_LABELS[type]} files here: ${match.entries.map((one) => one.file.id).join(", ")} — name one by its path`,
      );
    }
    if (match.kind === "one") {
      const found = match.entry.file;
      return { relative: found.relative, id: found.id, key: match.entry.key, exists: true };
    }
    // In Global a new file goes in its type's folder, named with or without it.
    const folder = GLOBAL_FOLDER[type];
    const id = root.source === "global" && !rest.startsWith(`${folder}/`) ? `${folder}/${rest}` : rest;
    return {
      relative: pathForIdentity(id, type),
      id,
      key: keyOf(root.source, root.origin, id),
      exists: false,
    };
  });

/** Write a file of `type` where `reference` places it in `root`. */
export const writeConfigFile = (
  root: ConfigSourceRoot,
  type: ConfigFileType,
  reference: string,
  text: string,
): Effect.Effect<ConfigPlace, BadRequestError> =>
  Effect.gen(function* () {
    if (root.source === "builtin")
      return yield* bad("the shipped files are read-only: copy one to change it");
    const place = yield* placeIn(root, type, reference);
    const path = join(root.directory, place.relative);
    yield* Effect.tryPromise({
      try: async () => {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, text, { mode: 0o600 });
      },
      catch: (error) => bad(String(error)),
    });
    return place;
  });

/** The one root a write names: Global, a workspace of this server (the change's own by default),
 * or one of the change's checkouts. */
export const writableRoot = (
  target: {
    readonly scope: "global" | "workspace" | "repository";
    readonly workspace?: string;
    readonly repository?: string;
  },
  change: Change | undefined,
): Effect.Effect<ConfigSourceRoot, BadRequestError> =>
  Effect.gen(function* () {
    switch (target.scope) {
      case "global":
        return globalConfigRoot();
      case "workspace": {
        const id = target.workspace ?? (change === undefined ? undefined : workspaceOf(change).id);
        const workspace = workspaces().find((one) => one.id === id);
        if (workspace === undefined) return yield* bad(`no such workspace: ${id ?? ""}`);
        if (workspace.remote)
          return yield* bad(`${workspace.id} is a remote workspace: its own server holds its files`);
        return workspaceConfigRoot(workspace);
      }
      case "repository": {
        if (change === undefined) return yield* bad("a repository file belongs to a change: name the change");
        const found = (yield* configSourcesFor(change)).roots.find(
          (root) => root.source === "repository" && root.origin === target.repository,
        );
        if (found === undefined)
          return yield* bad(`no such repository in this change: ${target.repository ?? ""}`);
        return found;
      }
    }
  });
