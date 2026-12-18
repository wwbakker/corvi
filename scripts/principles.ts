/**
 * The repository's design principles and decisions: check them, and write their Level 0 map.
 *
 *   bun run principles            # check, then write docs/principles/README.md
 *   bun run principles --check    # check, and fail when the map is out of date (CI)
 *
 * Reads every `*.principle.md` and `*.decision.md` under `docs/`, as Corvi reads a checkout's:
 * identities are paths under `docs/`, and a `from` names a node of either type. Only the
 * repository is read — a `from` that names a workspace's node is what others working on it do not
 * have, so here it names nothing. Fails on a file that is no node, a `from` that names nothing or
 * several, a reason left out, and a cycle. Notes, and passes, a node whose `context` was not
 * reviewed for a year (`reviewed:`), and a name two files answer.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

import { format, resolveConfig } from "prettier";

import { identityOf, typeOf } from "@corvi/contracts/config-files";
import { buildPrincipleGraph, type GraphNode } from "@corvi/principles/graph";
import { formatPrincipleMap } from "@corvi/principles/map";
import { isoDate, mergePrincipleFiles, type PrincipleFileInput } from "@corvi/principles/model";

const DOCS = "docs";
const MAP = join(DOCS, "principles", "README.md");

type Found = PrincipleFileInput & { readonly path: string };

/** Every principle and decision under `docs/`, by path. Dot-entries are skipped. */
const findFiles = (root: string, origin: string): readonly Found[] => {
  const found: Found[] = [];
  const visit = (folder: string): void => {
    const entries = readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        visit(path);
        continue;
      }
      const type = typeOf(entry.name);
      if (!entry.isFile() || (type !== "principle" && type !== "decision")) continue;
      const id = identityOf(path.slice(DOCS.length + 1));
      if (id === undefined) continue;
      found.push({
        id,
        kind: type,
        source: "repository",
        origin,
        path,
        text: readFileSync(join(root, path), "utf8"),
      });
    }
  };
  if (existsSync(join(root, DOCS))) visit(DOCS);
  return found;
};

/** What is wrong with the repository's nodes, one line each, and the map they make, as prettier
 * writes it with the repository's own settings: the map is checked by `format:check` too, so it
 * reads the same to both. */
export const readPrinciples = async (
  root: string,
  today: string = isoDate(new Date()),
): Promise<{
  readonly problems: readonly string[];
  readonly notes: readonly string[];
  readonly map: string;
}> => {
  const files = findFiles(root, basename(root));
  const merged = mergePrincipleFiles(files);
  const nodes: GraphNode<Found>[] = merged.parsed.map((entry) => ({
    key: entry.key,
    file: entry.file,
    node: entry.value,
  }));
  const graph = buildPrincipleGraph(nodes, undefined, { today });
  const problems = [
    ...merged.skipped.flatMap((skipped) =>
      skipped.reasons.map((reason) => `${skipped.file.path}: ${reason}`),
    ),
    ...nodes.flatMap((node) =>
      (graph.problems.get(node.key) ?? []).map((problem) => `${node.file.path}: ${problem}`),
    ),
  ];
  const at = join(root, MAP);
  const map = await format(
    formatPrincipleMap(graph, (file) => relative(join(DOCS, "principles"), file.path)),
    { ...(await resolveConfig(at)), filepath: at },
  );
  // Worth a look, never a failure: a name two files answer, a context not reviewed for a year.
  const notes = nodes.flatMap((node) =>
    (graph.warnings.get(node.key) ?? []).map((warning) => `${node.file.path}: ${warning}`),
  );
  return { problems, notes, map };
};

const main = async (): Promise<number> => {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.error("usage: scripts/principles.ts [--check]");
    return 2;
  }
  const root = process.cwd();
  const { problems, notes, map } = await readPrinciples(root);
  for (const note of notes) console.error(`principles: note: ${note}`);
  for (const problem of problems) console.error(`principles: ${problem}`);
  if (problems.length > 0) return 1;
  const current = existsSync(join(root, MAP)) ? readFileSync(join(root, MAP), "utf8") : undefined;
  if (args[0] === "--check") {
    if (current === map) return 0;
    console.error(`principles: ${MAP} is out of date: run \`bun run principles\``);
    return 1;
  }
  if (current !== map) writeFileSync(join(root, MAP), map);
  return 0;
};

if (import.meta.main) process.exit(await main());
