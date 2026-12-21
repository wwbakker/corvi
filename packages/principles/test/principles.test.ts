import { expect, test } from "bun:test";

import type { ScopedFileInput } from "@corvi/markdown/scoped";
import { buildPrincipleGraph, type GraphNode, type PrincipleGraph } from "../src/graph.ts";
import { formatPrincipleMap } from "../src/map.ts";
import {
  mergePrincipleFiles,
  parsePrincipleFile,
  type PrincipleKind,
  type PrincipleNode,
} from "../src/model.ts";
import type { ScopedDiscovery } from "@corvi/markdown/scoped";

const principle = (summary: string, extra = ""): string =>
  `---\nsummary: ${summary}\ncontext: now\n${extra}---\n`;
const decision = (from: readonly (readonly [string, string])[], summary = "a choice"): string =>
  `---\nsummary: ${summary}\nfrom:\n${from.map(([id, because]) => `  - id: ${id}\n    because: "${because}"\n`).join("")}context: now\n---\n`;

type File = ScopedFileInput & { readonly kind: PrincipleKind; readonly text: string };
const file = (
  id: string,
  kind: PrincipleKind,
  text: string,
  source: ScopedFileInput["source"] = "repository",
): File => ({
  id,
  kind,
  text,
  source,
  ...(source === "repository" ? { origin: "corvi" } : { origin: "personal" }),
});

const graphOf = (
  files: readonly File[],
): { merged: ScopedDiscovery<PrincipleNode, File>; graph: PrincipleGraph<File> } => {
  const merged = mergePrincipleFiles(files);
  const nodes: GraphNode<File>[] = merged.parsed.map((entry) => ({
    key: entry.key,
    file: entry.file,
    node: entry.value,
  }));
  return { merged, graph: buildPrincipleGraph(nodes) };
};

test("a file without summary is no node, with the reasons", () => {
  expect(parsePrincipleFile("no frontmatter", "principle")).toEqual({
    reasons: ["no frontmatter: summary goes between --- lines"],
  });
  expect(parsePrincipleFile("---\nfrom: nope\n---\n", "decision")).toEqual({
    reasons: ["summary: one sentence is required", "from: a list of { id, because }"],
  });
});

test("context may be left out or blank, in a principle and a decision; what is not text is refused", () => {
  for (const kind of ["principle", "decision"] as const)
    for (const written of ["", "context:\n", 'context: ""\n', "context: >\n\n"]) {
      const parsed = parsePrincipleFile(`---\nsummary: S\n${written}---\n`, kind);
      expect(parsed).toEqual({ value: { kind, summary: "S", from: [], body: "" } });
      expect("value" in parsed && "context" in parsed.value).toBe(false);
    }
  expect(parsePrincipleFile("---\nsummary: S\ncontext: [a, b]\n---\n", "decision")).toEqual({
    reasons: ["context: text, or left out"],
  });
});

test("a node reads its summary, context, links, priority and body", () => {
  const parsed = parsePrincipleFile(
    "---\nsummary: S\npriority: 2\nfrom:\n  - id: a\n    because: B\n  - id: b\ncontext: >\n  C1\n  C2\n---\n\n## Trade-off\nT\n",
    "decision",
  );
  expect(parsed).toEqual({
    value: {
      kind: "decision",
      summary: "S",
      context: "C1 C2",
      from: [
        { id: "a", because: "B" },
        { id: "b", because: "" },
      ],
      priority: 2,
      body: "## Trade-off\nT",
    },
  });
});

test("from resolves across principles and decisions, and the tree follows the first parent", () => {
  const { graph } = graphOf([
    file("principles/simplicity", "principle", principle("simple", "priority: 1\n")),
    file("principles/joy", "principle", principle("joy", "priority: 3\n")),
    file("principles/local", "principle", principle("local", "priority: 2\n")),
    file(
      "principles/decisions/files",
      "decision",
      decision([
        ["simplicity", "no db"],
        ["local", "readable"],
      ]),
    ),
    file("principles/decisions/typed", "decision", decision([["files", "kinds by extension"]])),
  ]);
  expect(graph.problems.size).toBe(0);
  expect(graph.tree.map((row) => [row.node.file.id, row.depth, row.also.map((one) => one.file.id)])).toEqual([
    ["principles/simplicity", 0, []],
    ["principles/decisions/files", 1, ["principles/local"]],
    ["principles/decisions/typed", 2, []],
    ["principles/local", 0, []],
    ["principles/joy", 0, []],
  ]);
  expect(
    graph.edges.map((edge) => `${edge.child.file.id} → ${edge.parent.file.id}: ${edge.because}`),
  ).toEqual([
    "principles/decisions/files → principles/simplicity: no db",
    "principles/decisions/files → principles/local: readable",
    "principles/decisions/typed → principles/decisions/files: kinds by extension",
  ]);
});

test("what is wrong with the whole is said on the nodes", () => {
  const { graph } = graphOf([
    file("root", "principle", principle("r")),
    file("rooted", "principle", `---\nsummary: x\ncontext: y\nfrom:\n  - id: root\n    because: z\n---\n`),
    file("orphan", "decision", principle("no parents")),
    file("lazy", "decision", decision([["root", ""]])),
    file("lost", "decision", decision([["nowhere", "?"]])),
  ]);
  expect(graph.problems.get("repository:corvi:rooted")).toEqual([
    "a principle is a root and follows from nothing: make it a decision",
  ]);
  expect(graph.problems.get("repository:corvi:orphan")).toEqual([
    "from: a decision follows from at least one principle or decision",
  ]);
  expect(graph.problems.get("repository:corvi:lazy")).toEqual([
    'from "root": because is required — why does this follow from it?',
  ]);
  expect(graph.problems.get("repository:corvi:lost")).toEqual(['no principle or decision "nowhere"']);
});

test("a cycle is found once and said on each of its nodes, and every node is still in the tree", () => {
  const { graph } = graphOf([
    file("a", "decision", decision([["c", "1"]])),
    file("b", "decision", decision([["a", "2"]])),
    file("c", "decision", decision([["b", "3"]])),
    file("self", "decision", decision([["self", "4"]])),
  ]);
  expect(graph.cycles).toHaveLength(2);
  expect(graph.problems.get("repository:corvi:b")?.[0]).toMatch(/^in a cycle: /);
  expect(graph.problems.get("repository:corvi:self")).toEqual([
    "in a cycle: repository:corvi:self → repository:corvi:self",
  ]);
  expect(graph.tree.map((row) => row.node.file.id).sort()).toEqual(["a", "b", "c", "self"]);
});

test("a principle and a decision of one identity are one name: naming it is ambiguous", () => {
  const { graph } = graphOf([
    file("x/simplicity", "principle", principle("p")),
    file("y/simplicity", "decision", decision([["x/simplicity", "path is exact"]])),
    file("z", "decision", decision([["simplicity", "which?"]])),
  ]);
  expect(graph.problems.get("repository:corvi:z")?.[0]).toMatch(/names several principle or decision files/);
  expect(graph.warnings.get("repository:corvi:x/simplicity")).toHaveLength(1);
  expect(graph.warnings.get("repository:corvi:y/simplicity")).toHaveLength(1);
});

test("a principle and a decision of one name in one folder are both kept, and told to rename one", () => {
  const { graph } = graphOf([
    file("root", "principle", principle("p")),
    file("x", "principle", principle("a principle")),
    file(
      "x",
      "decision",
      decision([
        ["root", "it follows"],
        ["root", "twice, while edited"],
      ]),
    ),
  ]);
  expect(graph.problems.get("repository:corvi:x")).toEqual([
    "a principle and a decision share the name x: rename one",
  ]);
  // Both are in the tree, each in its own place: the principle a root, the decision under root,
  // its repeated parent not shown again beside it.
  expect(graph.tree.map((row) => [row.node.node.kind, row.node.file.id, row.depth, row.also.length])).toEqual(
    [
      ["principle", "root", 0, 0],
      ["decision", "x", 1, 0],
      ["principle", "x", 0, 0],
    ],
  );
});

test("a repository's node that follows from a workspace's is warned about", () => {
  const { graph } = graphOf([
    file("mine", "principle", principle("personal"), "workspace"),
    file("ours", "decision", decision([["mine", "I like it"]])),
  ]);
  expect(graph.problems.size).toBe(0);
  expect(graph.warnings.get("repository:corvi:ours")).toEqual([
    'from "mine" names a workspace file: others working on the repository do not have it',
  ]);
});

test("the map lists every node once, indented under its first parent", () => {
  const { graph } = graphOf([
    file("principles/simplicity", "principle", principle("Simpler is better.")),
    file("principles/local", "principle", principle("Read a signature, know the call.")),
    file(
      "principles/files",
      "decision",
      decision(
        [
          ["simplicity", "a"],
          ["local", "b"],
        ],
        "Plain files.",
      ),
    ),
  ]);
  const map = formatPrincipleMap(graph, (one) => `${one.id.slice("principles/".length)}.${one.kind}.md`);
  expect(map.split("\n").filter((line) => line.trimStart().startsWith("- "))).toEqual([
    "- **[local](local.principle.md)** — Read a signature, know the call.",
    "- **[simplicity](simplicity.principle.md)** — Simpler is better.",
    "  - [files](files.decision.md) — Plain files. (also: local)",
  ]);
});

test("given today, a node never reviewed or not for a year is warned about; a fresh one is not", () => {
  const nodes = mergePrincipleFiles([
    file("fresh", "principle", principle("f", "reviewed: 2026-03-01\n")),
    file("edge", "principle", principle("e", "reviewed: 2025-12-18\n")),
    file("old", "principle", principle("o", "reviewed: 2025-12-17\n")),
    file("never", "principle", principle("n")),
    // Nothing to review: no context, dated or not.
    file("bare", "principle", "---\nsummary: b\n---\n"),
    file("bare-old", "principle", "---\nsummary: b\nreviewed: 2020-01-01\n---\n"),
  ]).parsed.map((entry) => ({ key: entry.key, file: entry.file, node: entry.value }));
  const graph = buildPrincipleGraph(nodes, undefined, { today: "2026-12-18" });
  expect(graph.warnings.get("repository:corvi:fresh")).toBeUndefined();
  expect(graph.warnings.get("repository:corvi:edge")).toBeUndefined();
  expect(graph.warnings.get("repository:corvi:old")).toEqual([
    "context last reviewed 2025-12-17: does it still hold?",
  ]);
  expect(graph.warnings.get("repository:corvi:never")).toEqual([
    "context last reviewed never: does it still hold?",
  ]);
  expect(graph.warnings.get("repository:corvi:bare")).toBeUndefined();
  expect(graph.warnings.get("repository:corvi:bare-old")).toBeUndefined();
  // Without today, nothing is judged stale.
  expect(buildPrincipleGraph(nodes).warnings.size).toBe(0);
  // A date is a date, and one the calendar has.
  for (const written of ["soon", "2026-02-30", "2026-18-12"])
    expect(parsePrincipleFile(principle("x", `reviewed: ${written}\n`), "principle")).toEqual({
      reasons: ["reviewed: a date, YYYY-MM-DD"],
    });
  // A year before a leap day is the last of that February.
  const leap = mergePrincipleFiles([
    file("feb", "principle", principle("f", "reviewed: 2027-02-28\n")),
    file("before", "principle", principle("b", "reviewed: 2027-02-27\n")),
  ]).parsed.map((entry) => ({ key: entry.key, file: entry.file, node: entry.value }));
  const onLeapDay = buildPrincipleGraph(leap, undefined, { today: "2028-02-29" });
  expect(onLeapDay.warnings.get("repository:corvi:feb")).toBeUndefined();
  expect(onLeapDay.warnings.get("repository:corvi:before")).toHaveLength(1);
});
