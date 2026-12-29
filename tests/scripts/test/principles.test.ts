/** `bun run principles` checks the cards of `docs/principles` and writes their map. */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testTempDir } from "@corvi/test-support/temp";
import { readPrinciples } from "../../../scripts/principles.ts";

const SCRIPT = join(import.meta.dir, "../../../scripts/principles.ts");

const rootWith = async (cards: Readonly<Record<string, string>>): Promise<string> => {
  const root = await testTempDir("principles");
  mkdirSync(join(root, "docs/principles"), { recursive: true });
  for (const [name, card] of Object.entries(cards)) writeFileSync(join(root, "docs/principles", name), card);
  return root;
};
const from = (...ids: readonly string[]): string =>
  `from:\n${ids.map((id) => `  - id: ${id}\n    because: b\n`).join("")}`;

test("each decision is under what it follows from first, and names its other parents", async () => {
  const root = await rootWith({
    "small.principle.md": "---\nsummary: Small.\npriority: 2\n---\n",
    "clear.principle.md": "---\nsummary: Clear.\npriority: 1\n---\n",
    "one.decision.md": `---\nsummary: One.\n${from("small", "clear")}---\n`,
    "two.decision.md": `---\nsummary: Two.\n${from("one")}---\n`,
  });
  const { problems, notes, map } = await readPrinciples(root);
  expect({ problems, notes }).toEqual({ problems: [], notes: [] });
  expect(map.slice(map.indexOf("- **"))).toBe(
    [
      "- **[clear](clear.principle.md)** — Clear.",
      "- **[small](small.principle.md)** — Small.",
      "  - [one](one.decision.md) — One. (also: clear)",
      "    - [two](two.decision.md) — Two.",
      "",
    ].join("\n"),
  );
});

test("what is wrong with a card is said with its file", async () => {
  const root = await rootWith({
    "root.principle.md": "---\nsummary: r\n---\n",
    "lost.decision.md": `---\nsummary: s\n${from("nowhere")}---\n`,
    "lazy.decision.md": "---\nsummary: s\nfrom:\n  - id: root\n---\n",
    "a.decision.md": `---\nsummary: s\n${from("b")}---\n`,
    "b.decision.md": `---\nsummary: s\n${from("a")}---\n`,
    "bad.decision.md": "no frontmatter\n",
    "mute.decision.md": `---\n${from("root")}---\n`,
    "root.decision.md": `---\nsummary: s\n${from("lost")}---\n`,
  });
  const { problems } = await readPrinciples(root);
  const about = (name: string): string =>
    problems.filter((it) => it.startsWith(`docs/principles/${name}: `)).join("\n");
  expect(about("lost.decision.md")).toContain('"nowhere" names no principle or decision');
  expect(about("lazy.decision.md")).toContain("because is required");
  expect(about("a.decision.md")).toContain("in a circle");
  expect(about("bad.decision.md")).toContain("no frontmatter");
  expect(about("mute.decision.md")).toContain("one sentence is required");
  expect(about("root.principle.md")).toContain("another one is called root");
});

test("a context that nobody looked at for a year is worth a note, and no failure", async () => {
  const card = (reviewed: string): string => `---\nsummary: s\ncontext: c\n${reviewed}---\n`;
  const root = await rootWith({
    "new.principle.md": card("reviewed: 2026-10-01\n"),
    "never.principle.md": card(""),
    "old.principle.md": card("reviewed: 2025-10-01\n"),
  });
  const { problems, notes } = await readPrinciples(root, Date.parse("2026-12-18"));
  expect(problems).toEqual([]);
  expect(notes.map((note) => note.split(":")[0])).toEqual([
    "docs/principles/never.principle.md",
    "docs/principles/old.principle.md",
  ]);
});

test("--check fails on a map that is out of date, and does not write it", async () => {
  const root = await rootWith({ "root.principle.md": "---\nsummary: r\n---\n" });
  const run = (...args: readonly string[]): number | null =>
    Bun.spawnSync(["bun", SCRIPT, ...args], { cwd: root }).exitCode;
  expect(run("--check")).toBe(1);
  expect(await Bun.file(join(root, "docs/principles/README.md")).exists()).toBe(false);
  expect(run()).toBe(0);
  expect(run("--check")).toBe(0);
});
