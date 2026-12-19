/** The principles and decisions a reader sees, as one graph: each `from` resolved to the node it
 * names, what is wrong with the whole, and the tree a reader walks.
 *
 * Edges point from a node to what it follows from. A node may follow from several (a DAG, not a
 * tree); its first resolved `from` is its place in the tree, and the others are shown beside it.
 * What a reference names is the caller's view: by default `@corvi/markdown/scoped`'s forms and
 * order over the nodes given, as the node's own file sees them.
 *
 * Pure and browser-safe: the server's index, the editor and `bun run principles` build the same
 * graph from their own reads. */
import {
  describeReferenceProblem,
  nameOf,
  resolveReference,
  type ReferenceMatch,
  type ScopedFileInput,
} from "@corvi/markdown/scoped";

import type { PrincipleNode } from "./model.ts";

/** One node, as the caller read it: its key (`repository:corvi:principles/simplicity`), its file
 * and what the file says. */
export type GraphNode<F extends ScopedFileInput> = {
  readonly key: string;
  readonly file: F;
  readonly node: PrincipleNode;
};

/** What a reference in `child` names among the nodes. */
export type Resolve<F extends ScopedFileInput> = (
  child: GraphNode<F>,
  reference: string,
) => ReferenceMatch<GraphNode<F>>;

/** One resolved `from`: the child follows from the parent, for the reason given. `index` is its
 * place in the child's `from`. */
export type PrincipleEdge<F extends ScopedFileInput> = {
  readonly child: GraphNode<F>;
  readonly parent: GraphNode<F>;
  readonly because: string;
  readonly index: number;
};

/** One row of the tree, in reading order: a node under its first parent, with its other parents. */
export type TreeRow<F extends ScopedFileInput> = {
  readonly node: GraphNode<F>;
  readonly depth: number;
  /** The key of the row it sits under; none for a root. */
  readonly parent?: string;
  /** The parents it follows from besides that one. */
  readonly also: readonly GraphNode<F>[];
  readonly children: number;
};

export type PrincipleGraph<F extends ScopedFileInput> = {
  readonly nodes: readonly GraphNode<F>[];
  readonly edges: readonly PrincipleEdge<F>[];
  /** Why a node is wrong, by key: a `from` that names nothing or several, a reason left out, a
   * decision that follows from nothing, a principle that follows from something, a cycle. */
  readonly problems: ReadonlyMap<string, readonly string[]>;
  /** Worth a look, by key: a name that several nodes answer, a repository's node that follows
   * from a workspace's, a `context` not reviewed for a year (given `today`). */
  readonly warnings: ReadonlyMap<string, readonly string[]>;
  /** Each cycle once, its keys in order. */
  readonly cycles: readonly (readonly string[])[];
  /** Every node once, in reading order. */
  readonly tree: readonly TreeRow<F>[];
};

/** What the scoped resolver says a reference in `child` names among `nodes`. */
export const scopedResolver =
  <F extends ScopedFileInput>(nodes: readonly GraphNode<F>[]): Resolve<F> =>
  (child, reference) => {
    const match = resolveReference(
      nodes.map((node) => ({ node, file: node.file })),
      reference,
      child.file,
    );
    switch (match.kind) {
      case "one":
        return { kind: "one", entry: match.entry.node };
      case "ambiguous":
        return { kind: "ambiguous", entries: match.entries.map((entry) => entry.node) };
      case "none":
        return match;
    }
  };

const byName = <F extends ScopedFileInput>(one: GraphNode<F>, other: GraphNode<F>): number => {
  const a = nameOf(one.file.id);
  const b = nameOf(other.file.id);
  return a < b ? -1 : a > b ? 1 : one.key < other.key ? -1 : one.key > other.key ? 1 : 0;
};

/** Roots in reading order: principles by priority (none last), then anything else by name. */
const byRootOrder = <F extends ScopedFileInput>(one: GraphNode<F>, other: GraphNode<F>): number => {
  const rank = (node: GraphNode<F>): number => (node.node.kind === "principle" ? 0 : 1);
  if (rank(one) !== rank(other)) return rank(one) - rank(other);
  const priority = (node: GraphNode<F>): number => node.node.priority ?? Number.POSITIVE_INFINITY;
  if (priority(one) !== priority(other)) return priority(one) < priority(other) ? -1 : 1;
  return byName(one, other);
};

/** The strongly connected sets of more than one node, or of one that follows from itself. */
const cyclesOf = <F extends ScopedFileInput>(
  nodes: readonly GraphNode<F>[],
  parents: ReadonlyMap<GraphNode<F>, readonly PrincipleEdge<F>[]>,
): readonly (readonly GraphNode<F>[])[] => {
  const index = new Map<GraphNode<F>, number>();
  const low = new Map<GraphNode<F>, number>();
  const stack: GraphNode<F>[] = [];
  const onStack = new Set<GraphNode<F>>();
  const found: GraphNode<F>[][] = [];
  let counter = 0;
  const visit = (node: GraphNode<F>): void => {
    index.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const edge of parents.get(node) ?? []) {
      const next = edge.parent;
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0));
      } else if (onStack.has(next)) low.set(node, Math.min(low.get(node) ?? 0, index.get(next) ?? 0));
    }
    if (low.get(node) !== index.get(node)) return;
    const set: GraphNode<F>[] = [];
    for (;;) {
      const top = stack.pop();
      if (top === undefined) break;
      onStack.delete(top);
      set.push(top);
      if (top === node) break;
    }
    const selfLoop = set.length === 1 && (parents.get(node) ?? []).some((edge) => edge.parent === node);
    if (set.length > 1 || selfLoop) found.push(set.reverse());
  };
  for (const node of nodes) if (!index.has(node)) visit(node);
  return found;
};

/** How long a node's `context` holds before it is worth checking again. */
const REVIEW_MONTHS = 12;

/** The day `REVIEW_MONTHS` before `today` (`YYYY-MM-DD`): a review before it is stale. A day the
 * earlier month does not have is its last (a year before 2028-02-29 is 2027-02-28). */
const staleBefore = (today: string): string => {
  const [year = 0, month = 1, day = 1] = today.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 - REVIEW_MONTHS, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return first.toISOString().slice(0, 10);
};

/** The graph of `nodes`, each `from` resolved by `resolve`. Given `today` (`YYYY-MM-DD`), a node
 * whose `context` was never reviewed, or not for `REVIEW_MONTHS`, is warned about; one without a
 * `context` has nothing to review. */
export const buildPrincipleGraph = <F extends ScopedFileInput>(
  nodes: readonly GraphNode<F>[],
  resolve: Resolve<F> = scopedResolver(nodes),
  options: { readonly today?: string } = {},
): PrincipleGraph<F> => {
  const problems = new Map<string, string[]>();
  const warnings = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, text: string): void => {
    const list = map.get(key) ?? [];
    if (!list.includes(text)) list.push(text);
    map.set(key, list);
  };
  const edges: PrincipleEdge<F>[] = [];
  // By node, not by key: a principle and a decision of one name in one folder share a key, and
  // each keeps its own place.
  const parents = new Map<GraphNode<F>, PrincipleEdge<F>[]>();

  const byKey = new Map<string, GraphNode<F>[]>();
  for (const node of nodes) byKey.set(node.key, [...(byKey.get(node.key) ?? []), node]);
  for (const [key, same] of byKey)
    if (same.length > 1)
      add(
        problems,
        key,
        `${same
          .map((node) => `a ${node.node.kind}`)
          .sort()
          .reverse()
          .join(" and ")} share the name ${nameOf(same[0]?.file.id ?? key)}: rename one`,
      );

  for (const child of nodes) {
    const { kind, from } = child.node;
    if (kind === "principle" && from.length > 0)
      add(problems, child.key, "a principle is a root and follows from nothing: make it a decision");
    if (kind === "decision" && from.length === 0)
      add(problems, child.key, "from: a decision follows from at least one principle or decision");
    from.forEach((link, index) => {
      if (link.because === "")
        add(problems, child.key, `from "${link.id}": because is required — why does this follow from it?`);
      const match = resolve(child, link.id);
      const problem = describeReferenceProblem("principle or decision", link.id, match);
      if (problem !== undefined) add(problems, child.key, problem);
      if (match.kind === "ambiguous") {
        for (const entry of match.entries)
          add(
            warnings,
            entry.key,
            `"${link.id}" in ${child.key} names this and ${match.entries.length - 1} other: name one by its path`,
          );
      }
      if (match.kind !== "one") return;
      const parent = match.entry;
      if (child.file.source === "repository" && parent.file.source === "workspace")
        add(
          warnings,
          child.key,
          `from "${link.id}" names a workspace file: others working on the repository do not have it`,
        );
      const edge: PrincipleEdge<F> = { child, parent, because: link.because, index };
      edges.push(edge);
      parents.set(child, [...(parents.get(child) ?? []), edge]);
    });
  }

  if (options.today !== undefined) {
    const before = staleBefore(options.today);
    for (const node of nodes) {
      const { context, reviewed } = node.node;
      if (context === undefined) continue;
      if (reviewed === undefined || reviewed < before)
        add(warnings, node.key, `context last reviewed ${reviewed ?? "never"}: does it still hold?`);
    }
  }

  const cycles = cyclesOf(nodes, parents).map((cycle) => cycle.map((node) => node.key));
  for (const cycle of cycles) {
    const path = [...cycle, cycle[0]].join(" → ");
    for (const key of cycle) add(problems, key, `in a cycle: ${path}`);
  }

  // Each node once, under its first parent; a cycle no root reaches starts from its first node.
  const primary = new Map<GraphNode<F>, GraphNode<F>>();
  for (const node of nodes) {
    const first = parents.get(node)?.[0];
    if (first !== undefined) primary.set(node, first.parent);
  }
  const under = new Map<GraphNode<F>, GraphNode<F>[]>();
  for (const node of nodes) {
    const parent = primary.get(node);
    if (parent !== undefined) under.set(parent, [...(under.get(parent) ?? []), node]);
  }
  for (const list of under.values()) list.sort(byName);
  const tree: TreeRow<F>[] = [];
  const placed = new Set<GraphNode<F>>();
  const place = (node: GraphNode<F>, depth: number, parent: GraphNode<F> | undefined): void => {
    if (placed.has(node)) return;
    placed.add(node);
    const below = (under.get(node) ?? []).filter((one) => !placed.has(one));
    // Its other parents, each once (a `from` may name one twice while it is being edited).
    const also = [
      ...new Set((parents.get(node) ?? []).map((edge) => edge.parent).filter((one) => one !== parent)),
    ];
    tree.push({
      node,
      depth,
      ...(parent === undefined ? {} : { parent: parent.key }),
      also,
      children: below.length,
    });
    for (const one of below) place(one, depth + 1, node);
  };
  for (const root of nodes.filter((node) => !primary.has(node)).sort(byRootOrder)) place(root, 0, undefined);
  for (const left of [...nodes].sort(byName)) place(left, 0, undefined);

  return { nodes, edges, problems, warnings, cycles, tree };
};
