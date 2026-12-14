/** Where one change's configuration files are, and the one reader that finds them by type.
 *
 * A file's type is its double extension (`@corvi/contracts/config-files`); no folder name has
 * meaning. Each source is a root walked whole:
 *
 * - **global** — the five folders beside the config file (`actions/`, `harnesses/`, …) until
 *   Global goes (epic part 4). A file of any type may be in any of them. An identity is relative to
 *   the config directory (`harnesses/claude`).
 * - **workspace** — the workspace's own folder beside the config file, all of it.
 * - **repository** — each checkout's `.corvi/`.
 * - **builtin** — the shipped harness profiles, read in place. The other shipped kinds are copied
 *   into Global once (`settings/server/builtinCopies.ts`) and read from there.
 *
 * Read fresh on every call, so an edit or a new file needs no restart. A folder that is missing or
 * unreadable is no files; a file that cannot be read is still returned (`readable: false`) so it is
 * listed with a reason rather than hidden. Dot-entries are skipped, and so are links to folders: a
 * walk never loops.
 */
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { Effect } from "effect";

import { builtinHarnessProfilesDir } from "@corvi/agents/node";
import { identityOf, typeOf, type ConfigFileType } from "@corvi/contracts/config-files";
import type { ScopedSource } from "@corvi/markdown/scoped";
import type { Change } from "@corvi/changes/record";
import { checkoutFor } from "../change/checkouts.ts";
import { configPath, workspaceOf } from "../workspace/server/index.ts";

/** The folders beside the config file that make up the Global root. */
export const GLOBAL_FOLDERS = [
  "actions",
  "harnesses",
  "subagents",
  "workflow-steps",
  "workflow-templates",
] as const;

/** One root of one source, as discovery walks it. */
export type ConfigSourceRoot = {
  readonly source: ScopedSource;
  /** The workspace id or repository name. */
  readonly origin?: string;
  readonly originLabel?: string;
  /** The directory identities are relative to. */
  readonly directory: string;
  /** Only these folders of it are walked (Global's five); all of it when absent. */
  readonly only?: readonly string[];
  /** Only these identities are offered from it (a wizard's tracked files). */
  readonly include?: readonly string[];
};

/** The scope roots a harness profile's relative `include`/`exclude` path, or an action's
 * `{checkout}`, resolves against: the config directory, a workspace's directory, a checkout. */
export type ConfigBases = {
  readonly global: string;
  readonly workspaces: readonly { readonly id: string; readonly dir: string }[];
  readonly repositories: readonly { readonly name: string; readonly dir: string }[];
};

/** Every root a change draws its configuration from, in source order (built-in, global,
 * workspace, checkouts), and the bases its paths resolve against. */
export type ConfigSources = {
  readonly roots: readonly ConfigSourceRoot[];
  readonly bases: ConfigBases;
};

/** One typed file as discovery reads it. */
export type TypedFile = {
  readonly type: ConfigFileType;
  /** Its path within its root without the type extension. */
  readonly id: string;
  /** Its path within its root. */
  readonly relative: string;
  readonly source: ScopedSource;
  readonly origin?: string;
  readonly originLabel?: string;
  /** Where it is on disk. */
  readonly path: string;
  readonly text: string;
  readonly readable: boolean;
};

/** How many entries one root's walk looks at before it stops: a configuration folder is small,
 * and a link or a copied tree must not make every request slow. */
const WALK_LIMIT = 5000;
const DEPTH_LIMIT = 16;

/** Every typed file's path under `directory` (relative, `/`-separated), sorted. */
const walk = async (directory: string, only: readonly string[] | undefined): Promise<readonly string[]> => {
  const found: string[] = [];
  let seen = 0;
  // A link is followed only to a file inside the root: one that leaves it is not configuration.
  const rootReal = await realpath(directory).catch(() => undefined);
  const inside = (real: string): boolean =>
    rootReal !== undefined && (real === rootReal || real.startsWith(`${rootReal}${sep}`));
  const visit = async (relative: string, depth: number): Promise<void> => {
    if (depth > DEPTH_LIMIT || seen > WALK_LIMIT) return;
    const entries = await readdir(join(directory, relative), { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      seen += 1;
      if (seen > WALK_LIMIT) return;
      if (entry.name.startsWith(".")) continue;
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (relative === "" && only !== undefined && !only.includes(entry.name)) continue;
      if (entry.isDirectory()) {
        await visit(path, depth + 1);
        continue;
      }
      if (typeOf(entry.name) === undefined) continue;
      if (entry.isFile()) {
        found.push(path);
        continue;
      }
      // A link: a file it leads to inside the root is read, a folder is not walked.
      if (entry.isSymbolicLink()) {
        const real = await realpath(join(directory, path)).catch(() => undefined);
        if (real === undefined || !inside(real)) continue;
        const target = await stat(real).catch(() => undefined);
        if (target?.isFile() === true) found.push(path);
      }
    }
  };
  await visit("", 0);
  return found.sort();
};

/** Every typed file of one root. */
export const readRoot = (root: ConfigSourceRoot): Effect.Effect<readonly TypedFile[]> =>
  Effect.promise(async () => {
    const files: TypedFile[] = [];
    for (const relative of await walk(root.directory, root.only)) {
      const type = typeOf(relative);
      const id = identityOf(relative);
      if (type === undefined || id === undefined) continue;
      if (root.include !== undefined && !root.include.includes(id)) continue;
      const path = join(root.directory, relative);
      const text = await readFile(path, "utf8").then(
        (read) => ({ read }),
        () => undefined,
      );
      files.push({
        type,
        id,
        relative,
        source: root.source,
        ...(root.origin === undefined ? {} : { origin: root.origin }),
        ...(root.originLabel === undefined ? {} : { originLabel: root.originLabel }),
        path,
        text: text?.read ?? "",
        readable: text !== undefined,
      });
    }
    return files;
  });

/** Every typed file of `type` in the sources, in source order. */
export const typedFiles = (
  sources: ConfigSources,
  type: ConfigFileType,
): Effect.Effect<readonly TypedFile[]> =>
  Effect.map(
    Effect.forEach(
      sources.roots.filter((root) => root.source !== "builtin" || type === "harness"),
      readRoot,
    ),
    (all) => all.flat().filter((file) => file.type === type),
  );

/** The config directory: Global's root, and the parent of every workspace's folder. */
export const configDirectory = (): string => dirname(configPath());

/** A workspace's configuration folder on this server. */
export const workspaceConfigDirectory = (id: string): string => join(configDirectory(), "workspaces", id);

/** Global's root: its five folders beside the config file. */
export const globalConfigRoot = (): ConfigSourceRoot => ({
  source: "global",
  directory: configDirectory(),
  only: GLOBAL_FOLDERS,
});

const builtinRoot = (): ConfigSourceRoot => ({ source: "builtin", directory: builtinHarnessProfilesDir() });

/** A workspace's root: its whole folder. */
export const workspaceConfigRoot = (workspace: {
  readonly id: string;
  readonly name: string;
}): ConfigSourceRoot => ({
  source: "workspace",
  origin: workspace.id,
  originLabel: workspace.name,
  directory: workspaceConfigDirectory(workspace.id),
});

/** The roots a change draws from: built-in, Global, its workspace and its checkouts' `.corvi/`. */
export const configSourcesFor = (change: Change): Effect.Effect<ConfigSources> =>
  Effect.gen(function* () {
    const workspace = workspaceOf(change);
    const repositories: ConfigSourceRoot[] = [];
    const bases: { name: string; dir: string }[] = [];
    for (const spec of change.checkouts ?? []) {
      const checkout = yield* checkoutFor(change, spec.path);
      if (!checkout) continue;
      const name = basename(spec.path);
      repositories.push({
        source: "repository",
        origin: name,
        originLabel: name,
        directory: join(checkout, ".corvi"),
      });
      bases.push({ name, dir: checkout });
    }
    return {
      roots: [builtinRoot(), globalConfigRoot(), workspaceConfigRoot(workspace), ...repositories],
      bases: {
        global: configDirectory(),
        workspaces: [{ id: workspace.id, dir: workspaceConfigDirectory(workspace.id) }],
        repositories: bases,
      },
    };
  });

/** The same roots before a change exists — the wizard, the orchestrator: built-in, Global and the
 * workspace, and optionally checkouts the caller names (a wizard's source repositories). */
export const workspaceConfigSources = (
  workspace: { readonly id: string; readonly name: string },
  repositories: readonly {
    readonly name: string;
    readonly path: string;
    readonly include?: readonly string[];
  }[] = [],
  options: { readonly workspace?: boolean } = {},
): ConfigSources => ({
  roots: [
    builtinRoot(),
    globalConfigRoot(),
    ...(options.workspace === false ? [] : [workspaceConfigRoot(workspace)]),
    ...repositories.map((repository): ConfigSourceRoot => ({
      source: "repository",
      origin: repository.name,
      originLabel: repository.name,
      directory: join(repository.path, ".corvi"),
      ...(repository.include === undefined ? {} : { include: repository.include }),
    })),
  ],
  bases: {
    global: configDirectory(),
    workspaces: [{ id: workspace.id, dir: workspaceConfigDirectory(workspace.id) }],
    repositories: repositories.map((repository) => ({ name: repository.name, dir: repository.path })),
  },
});

/** A typed file as a kind's pure discovery takes it. */
export type DiscoveryInput = {
  readonly id: string;
  readonly source: ScopedSource;
  readonly origin?: string;
  readonly originLabel?: string;
  readonly text: string;
  readonly readable: boolean;
};

export const discoveryInputOf = (file: TypedFile): DiscoveryInput => ({
  id: file.id,
  source: file.source,
  ...(file.origin === undefined ? {} : { origin: file.origin }),
  ...(file.originLabel === undefined ? {} : { originLabel: file.originLabel }),
  text: file.text,
  readable: file.readable,
});

/** The typed files of `type` the sources hold, as discovery takes them. */
export const discoveryInputs = (
  sources: ConfigSources,
  type: ConfigFileType,
): Effect.Effect<readonly DiscoveryInput[]> =>
  Effect.map(typedFiles(sources, type), (files) => files.map(discoveryInputOf));
