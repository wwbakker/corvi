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
 * several, a reason left out, and a cycle.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

import { identityOf, typeOf } from "@corvi/contracts/config-files";
import { buildPrincipleGraph, type GraphNode } from "@corvi/principles/graph";
import { formatPrincipleMap } from "@corvi/principles/map";
import { mergePrincipleFiles, parsePrincipleFile, type PrincipleFileInput } from "@corvi/principles/model";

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

/** What is wrong with the repository's nodes, one line each, and the map they make. */
export const readPrinciples = (
  root: string,
): { readonly problems: readonly string[]; readonly map: string } => {
  const files = findFiles(root, basename(root));
  const merged = mergePrincipleFiles(files);
  const nodes: GraphNode<Found>[] = merged.parsed.map((entry) => ({
    key: entry.key,
    file: entry.file,
    node: entry.value,
  }));
  const graph = buildPrincipleGraph(nodes);
  const problems = [
    ...files.flatMap((file) => {
      const parsed = parsePrincipleFile(file.text, file.kind);
      return "reasons" in parsed ? parsed.reasons.map((reason) => `${file.path}: ${reason}`) : [];
    }),
    ...nodes.flatMap((node) =>
      (graph.problems.get(node.key) ?? []).map((problem) => `${node.file.path}: ${problem}`),
    ),
  ];
  const map = formatPrincipleMap(graph, (file) => relative(join(DOCS, "principles"), file.path));
  return { problems, map };
};

const main = (): number => {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.error("usage: scripts/principles.ts [--check]");
    return 2;
  }
  const root = process.cwd();
  const { problems, map } = readPrinciples(root);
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

if (import.meta.main) process.exit(main());
