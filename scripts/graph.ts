/**
 * The workspace dependency graph: which workspace depends on which, and how.
 *
 *   bun run graph                  # Mermaid, for reading or pasting
 *   bun run graph --json           # the graph as data
 *   bun run graph --write          # refresh the copy in docs/guides/architecture.md
 *   bun run graph --check          # fail when that copy is out of date (CI)
 *
 * Two kinds of edge, both mechanical:
 *
 * - **import**: a workspace's `package.json` depends on another. `bun run boundaries` checks that
 *   every cross-workspace import is declared there.
 * - **runtime**: a workspace reaches another by path rather than by import — starts its process,
 *   serves its build, reads its files. Declared as `runtime` (target → how) in
 *   `architecture.json`; `bun run boundaries` checks that every such path in the code is declared
 *   and every declaration still has one.
 *
 * `scripts/test-run.ts --affected` selects tests from the import edges of this graph. A runtime edge
 * is a fact about the running application, not about a workspace's tests: a test that really
 * reaches another workspace by path lives in the integration workspace (`tests/integration`), which
 * imports every workspace.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One workspace: its package name, its directory (repo-relative, POSIX), the workspaces its
 * manifest depends on, and the ones it reaches by path with how. */
export interface Workspace {
  readonly name: string;
  readonly dir: string;
  readonly imports: readonly string[];
  readonly runtime: Readonly<Record<string, string>>;
}

const MANIFEST_DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

type Manifest = { name?: string; workspaces?: { packages?: string[] } | string[] } & Partial<
  Record<(typeof MANIFEST_DEPENDENCY_FIELDS)[number], Record<string, string>>
>;

type ArchitectureFile = {
  readonly packages?: Readonly<Record<string, { readonly runtime?: Readonly<Record<string, string>> }>>;
};

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

/** Every directory the root manifest's workspace patterns name, repo-relative and POSIX, sorted:
 * a pattern is a directory (`tools/cli`) or a directory's children (`apps/*`). */
const workspaceCandidates = (root: string): readonly string[] => {
  const declared = readJson<Manifest>(join(root, "package.json")).workspaces;
  const patterns = (Array.isArray(declared) ? declared : declared?.packages) ?? [];
  const dirs = new Set<string>();
  for (const pattern of patterns) {
    const clean = pattern.replace(/\/+$/, "");
    if (!clean.includes("*")) {
      if (existsSync(join(root, clean))) dirs.add(clean);
      continue;
    }
    // One `*` stands for one directory level, at the end (`integrations/*`) or inside
    // (`integrations/*/harness`).
    const parts = clean.split("/");
    const star = parts.indexOf("*");
    if (parts.filter((part) => part.includes("*")).length !== 1 || star === -1)
      throw new Error(`unsupported workspace pattern: ${pattern}`);
    const parent = parts.slice(0, star).join("/");
    const rest = parts.slice(star + 1);
    if (!existsSync(join(root, parent))) continue;
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      const dir = [parent, entry.name, ...rest].join("/");
      if (entry.isDirectory() && existsSync(join(root, dir))) dirs.add(dir);
    }
  }
  return [...dirs].sort();
};

/** The workspace directories the root manifest declares, repo-relative and POSIX, sorted. A
 * candidate without a `package.json` (a leftover build folder) is not a workspace. The one
 * discovery shared by `bun run boundaries` and this graph, so both see the same workspaces. */
export const findWorkspaceDirs = (root: string = process.cwd()): readonly string[] =>
  workspaceCandidates(root).filter((dir) => existsSync(join(root, dir, "package.json")));

/** The candidates a removed package left behind: no `package.json`, but the `node_modules` an
 * install gave it, which git ignores and so keeps across the commit that removed the package. */
export const findLeftoverWorkspaceDirs = (root: string = process.cwd()): readonly string[] =>
  workspaceCandidates(root).filter(
    (dir) => !existsSync(join(root, dir, "package.json")) && existsSync(join(root, dir, "node_modules")),
  );

/** The declared graph, or none when the root has no `architecture.json`. A file that is there but
 * does not parse is an error, not an empty graph: that would silently drop every runtime edge. */
const readArchitecture = (root: string): ArchitectureFile => {
  const path = join(root, "architecture.json");
  return existsSync(path) ? readJson<ArchitectureFile>(path) : {};
};

/** The workspaces with both kinds of edge. Import edges are kept only where they name another
 * workspace. A manifest without a name is an error. */
export const discoverWorkspaces = (root: string = process.cwd()): readonly Workspace[] => {
  const architecture = readArchitecture(root);
  const manifests = findWorkspaceDirs(root).map((dir) => {
    const manifest = readJson<Manifest>(join(root, dir, "package.json"));
    if (manifest.name === undefined) throw new Error(`${dir}/package.json has no name`);
    return { dir, manifest, name: manifest.name };
  });
  const names = new Set(manifests.map(({ name }) => name));
  return manifests.map(({ dir, manifest, name }) => ({
    name,
    dir,
    imports: [
      ...new Set(
        MANIFEST_DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})).filter((dep) =>
          names.has(dep),
        ),
      ),
    ].sort(),
    runtime: architecture.packages?.[name]?.runtime ?? {},
  }));
};

/** Everything a workspace depends on directly, by either kind of edge. */
export const dependenciesOf = (workspace: Workspace): readonly string[] => [
  ...new Set([...workspace.imports, ...Object.keys(workspace.runtime)]),
];

/** The workspace a repo-relative path belongs to, if any: the deepest one, so a workspace nested
 * in another's directory owns its own files. */
export const workspaceOf = (file: string, workspaces: readonly Workspace[]): Workspace | undefined =>
  workspaces
    .filter((workspace) => file.startsWith(`${workspace.dir}/`))
    .reduce<Workspace | undefined>(
      (deepest, workspace) =>
        deepest === undefined || workspace.dir.length > deepest.dir.length ? workspace : deepest,
      undefined,
    );

/** Prose outside every workspace: guides and the manual, which no workspace's code reads, so a
 * change to it affects no workspace. (The one check that reads a guide, that the generated graph
 * in the architecture guide is current, is `bun run graph --check`, which CI runs on every push;
 * no test reads one.)
 * Markdown inside a workspace stays part of it — some of it is data (the `builtins/*.md` files). */
export const isProse = (file: string): boolean =>
  file.startsWith("docs/") || (!file.includes("/") && file.endsWith(".md"));

/** What a set of changed files affects. `all` when a changed file belongs to no workspace and is
 * not prose — the root manifest, the lockfile, `scripts/`, CI — since
 * everything may depend on it. Otherwise the changed workspaces and every workspace that imports
 * them, directly or not, each with the reason it is in. Runtime edges are not followed: they say
 * what the running application reaches, and a workspace's own tests reach only what they import
 * (see the module comment). */
export type Affected =
  | { readonly kind: "all"; readonly because: string }
  | { readonly kind: "workspaces"; readonly reasons: ReadonlyMap<string, string> };

export const affectedBy = (changed: readonly string[], workspaces: readonly Workspace[]): Affected => {
  const reasons = new Map<string, string>();
  const queue: string[] = [];
  for (const file of changed) {
    if (isProse(file)) continue;
    const workspace = workspaceOf(file, workspaces);
    if (workspace === undefined) return { kind: "all", because: file };
    if (!reasons.has(workspace.name)) {
      reasons.set(workspace.name, `changed (${file})`);
      queue.push(workspace.name);
    }
  }
  while (queue.length > 0) {
    const name = queue.shift()!;
    for (const dependent of workspaces) {
      if (reasons.has(dependent.name)) continue;
      if (dependent.imports.includes(name)) {
        reasons.set(dependent.name, `imports ${name}`);
        queue.push(dependent.name);
      }
    }
  }
  return { kind: "workspaces", reasons };
};

/** The import edges without the ones another path already implies: A → C goes when A reaches C
 * through B. What is left is what a reader needs to see the layering; nothing is lost, since the
 * implied edges follow. Runtime edges are kept whole: each one is a separate fact. */
export const reducedImports = (workspaces: readonly Workspace[]): ReadonlyMap<string, readonly string[]> => {
  const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));
  const reachable = (from: string, skipDirect: string): boolean => {
    // Is `skipDirect` reachable from `from` through some other import first?
    const seen = new Set<string>();
    const stack = (byName.get(from)?.imports ?? []).filter((name) => name !== skipDirect);
    while (stack.length > 0) {
      const name = stack.pop()!;
      if (name === skipDirect) return true;
      if (seen.has(name)) continue;
      seen.add(name);
      stack.push(...(byName.get(name)?.imports ?? []));
    }
    return false;
  };
  return new Map(
    workspaces.map((workspace) => [
      workspace.name,
      workspace.imports.filter((target) => !reachable(workspace.name, target)),
    ]),
  );
};

const nodeId = (name: string): string => name.replace(/^@[^/]+\//, "").replace(/[^A-Za-z0-9]/g, "_");

const GROUPS = [
  ["apps", "Applications"],
  ["packages", "Capabilities"],
  ["integrations", "Integrations"],
  ["tests", "Tests"],
] as const;

/** The graph as a Mermaid flowchart: workspaces grouped by kind, import edges solid (transitively
 * reduced), runtime edges dashed with how. Stable output, so a copy in the docs can be checked. */
export const toMermaid = (workspaces: readonly Workspace[]): string => {
  const out = ["flowchart LR"];
  for (const [folder, title] of GROUPS) {
    const members = workspaces.filter((workspace) => workspace.dir.startsWith(`${folder}/`));
    if (members.length === 0) continue;
    out.push(`  subgraph ${folder}["${title}"]`);
    for (const workspace of members) out.push(`    ${nodeId(workspace.name)}["${workspace.name}"]`);
    out.push("  end");
  }
  const reduced = reducedImports(workspaces);
  for (const workspace of workspaces)
    for (const target of reduced.get(workspace.name) ?? [])
      out.push(`  ${nodeId(workspace.name)} --> ${nodeId(target)}`);
  for (const workspace of workspaces)
    for (const [target, how] of Object.entries(workspace.runtime).sort(([a], [b]) => a.localeCompare(b)))
      out.push(`  ${nodeId(workspace.name)} -. "${how.replace(/"/g, "'")}" .-> ${nodeId(target)}`);
  return out.join("\n") + "\n";
};

export const toJson = (workspaces: readonly Workspace[]): string =>
  JSON.stringify(workspaces, null, 2) + "\n";

/** The generated copy in the architecture guide sits between these markers. */
const DOC = "docs/guides/architecture.md";
const BEGIN = "<!-- graph:begin (generated by `bun run graph --write`; do not edit) -->";
const END = "<!-- graph:end -->";

/** The guide with its generated block replaced by `mermaid`. */
export const withGraph = (doc: string, mermaid: string): string => {
  const begin = doc.indexOf(BEGIN);
  const end = doc.indexOf(END);
  if (begin < 0 || end < begin) throw new Error(`${DOC} has no ${BEGIN} … ${END} block`);
  return `${doc.slice(0, begin + BEGIN.length)}\n\n\`\`\`mermaid\n${mermaid}\`\`\`\n\n${doc.slice(end)}`;
};

const main = (): number => {
  const args = process.argv.slice(2);
  const workspaces = discoverWorkspaces();
  if (args.length === 0) {
    process.stdout.write(toMermaid(workspaces));
    return 0;
  }
  if (args.length === 1 && args[0] === "--json") {
    process.stdout.write(toJson(workspaces));
    return 0;
  }
  if (args.length === 1 && (args[0] === "--write" || args[0] === "--check")) {
    const doc = readFileSync(DOC, "utf8");
    const next = withGraph(doc, toMermaid(workspaces));
    if (args[0] === "--write") {
      if (next !== doc) writeFileSync(DOC, next);
      return 0;
    }
    if (next === doc) return 0;
    console.error(`graph: ${DOC} is out of date: run \`bun run graph --write\``);
    return 1;
  }
  console.error("usage: scripts/graph.ts [--json | --write | --check]");
  return 2;
};

if (import.meta.main) process.exit(main());
