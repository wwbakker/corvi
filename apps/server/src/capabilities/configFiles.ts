/** Where one change's configuration files are, and the one reader that finds them by type.
 *
 * A file's type is its double extension (`@corvi/contracts/config-files`); no folder name has
 * meaning. Each source is a root walked whole:
 *
 * - **workspace** — the workspace's own folder beside the config file, all of it.
 * - **repository** — each checkout's `.corvi/`, and its `docs/` for design principles and decisions
 *   only (nothing else there is configuration).
 * - **builtin** — the files Corvi ships, read where they ship and never copied. Each shipped
 *   folder is read flat (its own files, not its subfolders), so a built-in's identity is its file
 *   name (`plan`, `claude`): the shipped names are unique across the folders.
 *
 * Read fresh on every call, so an edit or a new file needs no restart. A folder that is missing or
 * unreadable is no files; a file that cannot be read is still returned (`readable: false`) so it is
 * listed with a reason rather than hidden. Dot-entries are skipped, and so are links to folders: a
 * walk never loops.
 */
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { Effect } from "effect";

import { builtinScriptsAndPromptsDir } from "@corvi/scripts-and-prompts/node";
import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import { HARNESSES } from "../harnesses/registry.ts";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "@corvi/change-workflow/node";
import { CONFIG_FILE_TYPES, identityOf, typeOf, type ConfigFileType } from "@corvi/contracts/config-files";
import { discoverSkills, SKILL_FILE, type SkillDiscovery, type SkillFolder } from "@corvi/agents/skills";
import type { ScopedSource } from "@corvi/markdown/scoped";
import type { Change } from "@corvi/changes/record";
import { checkoutFor } from "../change/checkouts.ts";
import { configPath, workspaceOf } from "../workspace/server/index.ts";

/** One root of one source, as discovery walks it. */
export type ConfigSourceRoot = {
  readonly source: ScopedSource;
  /** The workspace id or repository name. */
  readonly origin?: string;
  readonly originLabel?: string;
  /** The directory identities are relative to. */
  readonly directory: string;
  /** Only its own files are read, not its folders' (a shipped folder). */
  readonly flat?: boolean;
  /** Only these identities are offered from it (a wizard's tracked files). */
  readonly include?: readonly string[];
  /** Only files of these types are read from it; every type when absent. */
  readonly types?: readonly ConfigFileType[];
  /** False when its folders are never skills (a checkout's `docs/`). */
  readonly skills?: false;
  /** Where it is in the file API root that holds it (`.corvi/` or `docs/` in a checkout); `""`
   * when it is that root, or none holds it. */
  readonly prefix?: string;
};

/** A checkout's two roots: `.corvi/` for every type but the design principles and decisions, which
 * are repository documentation and live under `docs/` — so the two never share an identity. */
export const CHECKOUT_CONFIG = ".corvi";
export const CHECKOUT_DOCS = "docs";
const DOCS_TYPES: readonly ConfigFileType[] = ["principle", "decision"];
const CHECKOUT_CONFIG_TYPES: readonly ConfigFileType[] = CONFIG_FILE_TYPES.filter(
  (type) => !DOCS_TYPES.includes(type),
);

/** A checkout's roots, as one repository's source. */
export const checkoutRoots = (
  name: string,
  checkout: string,
  include?: readonly string[],
): readonly ConfigSourceRoot[] =>
  [
    { folder: CHECKOUT_CONFIG, types: CHECKOUT_CONFIG_TYPES },
    { folder: CHECKOUT_DOCS, types: DOCS_TYPES, skills: false as const },
  ].map(({ folder, ...reads }) => ({
    source: "repository",
    origin: name,
    originLabel: name,
    directory: join(checkout, folder),
    prefix: `${folder}/`,
    ...reads,
    ...(include === undefined ? {} : { include }),
  }));

/** The scope roots a harness profile's relative `include`/`exclude` path, or a script's or a
 * prompt's `{checkout}`, resolves against: a workspace's directory, a checkout. */
export type ConfigBases = {
  readonly workspaces: readonly { readonly id: string; readonly dir: string }[];
  readonly repositories: readonly { readonly name: string; readonly dir: string }[];
};

/** Every root a change draws its configuration from, in source order (built-in, workspace,
 * checkouts), and the bases its paths resolve against. */
export type ConfigSources = {
  readonly roots: readonly ConfigSourceRoot[];
  readonly bases: ConfigBases;
};

/** Whether a file was read from `root`: two roots of one checkout share its source and origin, so
 * its folder tells them apart. The shipped folders are one source, read as one root. */
export const isOfRoot = (
  file: Pick<TypedFile, "source" | "origin" | "path">,
  root: ConfigSourceRoot,
): boolean =>
  root.source === "builtin"
    ? file.source === "builtin"
    : file.source === root.source &&
      file.origin === root.origin &&
      file.path.startsWith(`${root.directory}${sep}`);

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

/** What one root's walk finds: every typed file's path and every skill folder's (relative,
 * `/`-separated), sorted. A skill's folder is not walked into: its files are the skill's, not
 * configuration. */
type RootContents = { readonly files: readonly string[]; readonly skills: readonly string[] };

const walk = async (root: ConfigSourceRoot): Promise<RootContents> => {
  const { directory } = root;
  const flat = root.flat === true;
  const types = root.types;
  const found: string[] = [];
  const skills: string[] = [];
  let seen = 0;
  // A link is followed only to a file inside the root: one that leaves it is not configuration.
  const rootReal = await realpath(directory).catch(() => undefined);
  const inside = (real: string): boolean =>
    rootReal !== undefined && (real === rootReal || real.startsWith(`${rootReal}${sep}`));
  const visit = async (relative: string, depth: number): Promise<void> => {
    if (depth > DEPTH_LIMIT || seen > WALK_LIMIT) return;
    const entries = await readdir(join(directory, relative), { withFileTypes: true }).catch(() => []);
    const skillFile =
      relative === "" || root.skills === false
        ? undefined
        : entries.find((entry) => entry.name === SKILL_FILE);
    // A SKILL.md makes its folder a skill: a file, or a link to a file inside the root, as for any
    // configuration file. A link that leaves the root, or leads nowhere, makes none.
    if (skillFile !== undefined) {
      const real = skillFile.isSymbolicLink()
        ? await realpath(join(directory, relative, SKILL_FILE)).catch(() => undefined)
        : undefined;
      const isSkill =
        skillFile.isFile() ||
        (real !== undefined && inside(real) && (await stat(real).catch(() => undefined))?.isFile() === true);
      if (isSkill) {
        skills.push(relative);
        return;
      }
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      seen += 1;
      if (seen > WALK_LIMIT) return;
      if (entry.name.startsWith(".")) continue;
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (flat) continue;
        await visit(path, depth + 1);
        continue;
      }
      const type = typeOf(entry.name);
      if (type === undefined || (types !== undefined && !types.includes(type))) continue;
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
  return { files: found.sort(), skills: skills.sort() };
};

/** What one root holds, from one walk: its typed files, and its skill folders with `SKILL.md` read. */
export type RootRead = { readonly files: readonly TypedFile[]; readonly skills: readonly SkillFolder[] };

/** One walk of a root, read: every typed file and every skill folder. */
export const readRootWith = (root: ConfigSourceRoot): Effect.Effect<RootRead> =>
  Effect.promise(async () => {
    const contents = await walk(root);
    const origin = {
      ...(root.origin === undefined ? {} : { origin: root.origin }),
      ...(root.originLabel === undefined ? {} : { originLabel: root.originLabel }),
    };
    const files: TypedFile[] = [];
    for (const relative of contents.files) {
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
        ...origin,
        path,
        text: text?.read ?? "",
        readable: text !== undefined,
      });
    }
    const skills: SkillFolder[] = [];
    for (const relative of contents.skills) {
      if (root.include !== undefined && !root.include.includes(relative)) continue;
      const path = join(root.directory, relative);
      const text = await readFile(join(path, SKILL_FILE), "utf8").catch(() => undefined);
      skills.push({ id: relative, source: root.source, ...origin, path, text });
    }
    return { files, skills };
  });

/** Every typed file of one root. */
export const readRoot = (root: ConfigSourceRoot): Effect.Effect<readonly TypedFile[]> =>
  Effect.map(readRootWith(root), (read) => read.files);

/** Every typed file of `type` in the sources, in source order. */
export const typedFiles = (
  sources: ConfigSources,
  type: ConfigFileType,
): Effect.Effect<readonly TypedFile[]> =>
  Effect.map(Effect.forEach(sources.roots, readRoot), (all) =>
    all.flat().filter((file) => file.type === type),
  );

/** Every skill of the sources, checked against each other: what a pane can be given, and what the
 * Configuration view says of each folder. */
export const skillsIn = (sources: ConfigSources): Effect.Effect<SkillDiscovery> =>
  Effect.map(Effect.forEach(sources.roots, readRootWith), (all) =>
    discoverSkills(all.flatMap((read) => read.skills)),
  );

/** The config directory: the parent of every workspace's folder. */
export const configDirectory = (): string => dirname(configPath());

/** A workspace's configuration folder on this server. */
export const workspaceConfigDirectory = (id: string): string => join(configDirectory(), "workspaces", id);

/** The folders Corvi ships its files in, each read flat: each harness's built-in profiles come
 * from its own integration. */
export const builtinFolders = (): readonly string[] => [
  builtinScriptsAndPromptsDir(),
  ...HARNESSES.all.map((harness) => harness.builtinProfiles),
  builtinSubagentProfilesDir(),
  builtinWorkflowStepsDir(),
  builtinWorkflowTemplatesDir(),
];

/** The built-in source: one root per shipped folder. */
export const builtinRoots = (): readonly ConfigSourceRoot[] =>
  builtinFolders().map((directory) => ({ source: "builtin", directory, flat: true }));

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

/** The roots a change draws from: built-in, its workspace and its checkouts' `.corvi/` and `docs/`. */
export const configSourcesFor = (change: Change): Effect.Effect<ConfigSources> =>
  Effect.gen(function* () {
    const workspace = workspaceOf(change);
    const repositories: ConfigSourceRoot[] = [];
    const bases: { name: string; dir: string }[] = [];
    for (const spec of change.checkouts ?? []) {
      const checkout = yield* checkoutFor(change, spec.path);
      if (!checkout) continue;
      const name = basename(spec.path);
      repositories.push(...checkoutRoots(name, checkout));
      bases.push({ name, dir: checkout });
    }
    return {
      roots: [...builtinRoots(), workspaceConfigRoot(workspace), ...repositories],
      bases: {
        workspaces: [{ id: workspace.id, dir: workspaceConfigDirectory(workspace.id) }],
        repositories: bases,
      },
    };
  });

/** The same roots before a change exists — the wizard, the orchestrator: built-in and the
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
    ...builtinRoots(),
    ...(options.workspace === false ? [] : [workspaceConfigRoot(workspace)]),
    ...repositories.flatMap((repository) =>
      checkoutRoots(repository.name, repository.path, repository.include),
    ),
  ],
  bases: {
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
