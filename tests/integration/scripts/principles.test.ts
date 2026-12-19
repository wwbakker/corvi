/** `bun run principles`: the repository's own tree is whole and its map current, and a broken tree
 * is refused with the file named. */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, resolveConfig } from "prettier";

import { testTempDir } from "../helpers.ts";
import { readPrinciples } from "../../../scripts/principles.ts";

const REPOSITORY = join(import.meta.dir, "../../..");

test("the repository's principles check clean, and its map is current and as prettier writes it", async () => {
  const { problems, map } = await readPrinciples(REPOSITORY);
  expect(problems).toEqual([]);
  expect(readFileSync(join(REPOSITORY, "docs/principles/README.md"), "utf8")).toBe(map);
  const at = join(REPOSITORY, "docs/principles/README.md");
  expect(await check(map, { ...(await resolveConfig(at)), filepath: at })).toBe(true);
});

test("a broken from, a missing reason, a cycle and a shared name are each said with the file", async () => {
  const root = await testTempDir("principles");
  try {
    const folder = join(root, "docs/principles");
    mkdirSync(folder, { recursive: true });
    const write = (name: string, text: string): void => writeFileSync(join(folder, name), text);
    write("root.principle.md", "---\nsummary: r\ncontext: c\n---\n");
    write("lost.decision.md", "---\nsummary: s\nfrom:\n  - id: nowhere\n    because: b\ncontext: c\n---\n");
    write("lazy.decision.md", "---\nsummary: s\nfrom:\n  - id: root\ncontext: c\n---\n");
    write("a.decision.md", "---\nsummary: s\nfrom:\n  - id: b\n    because: x\ncontext: c\n---\n");
    write("b.decision.md", "---\nsummary: s\nfrom:\n  - id: a\n    because: y\ncontext: c\n---\n");
    write("bad.decision.md", "no frontmatter\n");
    // A principle and a decision of one name: each named, and a broken one's own reason on it.
    write("twin.principle.md", "---\nsummary: t\ncontext: c\n---\n");
    write("twin.decision.md", "---\nsummary: t\nfrom:\n  - id: root\n    because: z\ncontext: c\n---\n");
    write("odd.principle.md", "---\nsummary: o\ncontext: c\n---\n");
    write("odd.decision.md", "---\ncontext: c\n---\n");
    const { problems, notes, map } = await readPrinciples(root, "2026-12-18");
    expect(problems).toEqual([
      "docs/principles/bad.decision.md: no frontmatter: summary goes between --- lines",
      "docs/principles/odd.decision.md: summary: one sentence is required",
      expect.stringMatching(/^docs\/principles\/a\.decision\.md: in a cycle: /),
      expect.stringMatching(/^docs\/principles\/b\.decision\.md: in a cycle: /),
      'docs/principles/lazy.decision.md: from "root": because is required — why does this follow from it?',
      'docs/principles/lost.decision.md: no principle or decision "nowhere"',
      "docs/principles/twin.decision.md: a principle and a decision share the name twin: rename one",
      "docs/principles/twin.principle.md: a principle and a decision share the name twin: rename one",
    ]);
    expect(map).toContain("- **[root](root.principle.md)** — r");
    // Not reviewed: a note, never a failure on its own.
    expect(notes).toContain(
      "docs/principles/root.principle.md: context last reviewed never: does it still hold?",
    );
    expect(map).toContain("[twin](twin.decision.md)");
    expect(map).toContain("**[twin](twin.principle.md)**");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tree of nodes without a context has nothing wrong and nothing to note", async () => {
  const root = await testTempDir("principles-bare");
  try {
    const folder = join(root, "docs/principles");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "root.principle.md"), "---\nsummary: r\n---\n");
    writeFileSync(
      join(folder, "choice.decision.md"),
      "---\nsummary: s\nfrom:\n  - id: root\n    because: b\n---\n",
    );
    const { problems, notes, map } = await readPrinciples(root);
    expect(problems).toEqual([]);
    expect(notes).toEqual([]);
    expect(map).toContain("[choice](choice.decision.md) — s");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tree whose only finding is a node not reviewed passes --check, with a note", async () => {
  const root = await testTempDir("principles-stale");
  try {
    const folder = join(root, "docs/principles");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "root.principle.md"), "---\nsummary: r\ncontext: c\n---\n");
    writeFileSync(join(folder, "README.md"), (await readPrinciples(root)).map);
    const run = Bun.spawn(["bun", join(REPOSITORY, "scripts/principles.ts"), "--check"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, error] = await Promise.all([run.exited, new Response(run.stderr).text()]);
    expect(error).toContain(
      "principles: note: docs/principles/root.principle.md: context last reviewed never: does it still hold?",
    );
    expect(code).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
