/** `bun run principles`: the repository's own tree is whole and its map current, and a broken tree
 * is refused with the file named. */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testTempDir } from "../helpers.ts";
import { readPrinciples } from "../../../scripts/principles.ts";

const REPOSITORY = join(import.meta.dir, "../../..");

test("the repository's principles check clean and its map is current", () => {
  const { problems, map } = readPrinciples(REPOSITORY);
  expect(problems).toEqual([]);
  expect(readFileSync(join(REPOSITORY, "docs/principles/README.md"), "utf8")).toBe(map);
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
    write("odd.decision.md", "---\nsummary: o\n---\n");
    const { problems, map } = readPrinciples(root);
    expect(problems).toEqual([
      "docs/principles/bad.decision.md: no frontmatter: summary and context go between --- lines",
      "docs/principles/odd.decision.md: context: what is true now is required",
      expect.stringMatching(/^docs\/principles\/a\.decision\.md: in a cycle: /),
      expect.stringMatching(/^docs\/principles\/b\.decision\.md: in a cycle: /),
      'docs/principles/lazy.decision.md: from "root": because is required — why does this follow from it?',
      'docs/principles/lost.decision.md: no principle or decision "nowhere"',
      "docs/principles/twin.decision.md: a principle and a decision share the name twin: rename one",
      "docs/principles/twin.principle.md: a principle and a decision share the name twin: rename one",
    ]);
    expect(map).toContain("- **[root](root.principle.md)** — r");
    expect(map).toContain("[twin](twin.decision.md)");
    expect(map).toContain("**[twin](twin.principle.md)**");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
