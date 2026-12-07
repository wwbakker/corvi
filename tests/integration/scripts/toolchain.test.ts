import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pinnedToolchain } from "../../../scripts/test-run.ts";

// CI and the development checkout run the Bun and Node that .tool-versions pins: CI through
// setup-bun's `bun-version-file` and setup-node's `node-version-file`, a checkout through mise or
// asdf. A version written into ci.yml again would be a second copy free to drift from the first.
const root = join(import.meta.dir, "..", "..", "..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
const countOf = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

test("every CI toolchain step reads its version from .tool-versions", () => {
  const ci = read(".github/workflows/ci.yml");
  expect(ci).not.toMatch(/^\s*(bun|node)-version:/m);
  const bunSteps = countOf(ci, /uses: oven-sh\/setup-bun@/g);
  const nodeSteps = countOf(ci, /uses: actions\/setup-node@/g);
  expect(bunSteps).toBeGreaterThan(0);
  expect(nodeSteps).toBeGreaterThan(0);
  expect(countOf(ci, /^\s*bun-version-file: \.tool-versions$/gm)).toBe(bunSteps);
  expect(countOf(ci, /^\s*node-version-file: \.tool-versions$/gm)).toBe(nodeSteps);
});

test(".tool-versions pins an exact Bun and Node that satisfy package.json engines", () => {
  const pinned = pinnedToolchain(read(".tool-versions"));
  const engines = (JSON.parse(read("package.json")) as { engines: { bun: string; node: string } }).engines;
  for (const [tool, version, range] of [
    ["bun", pinned.bun, engines.bun],
    ["node", pinned.node, engines.node],
  ] as const) {
    // bun:test ignores expect's message argument, so the tool is named in the compared value.
    expect({ tool, version, exact: /^\d+\.\d+\.\d+$/.test(version ?? "") }).toEqual({
      tool,
      version,
      exact: true,
    });
    expect({ tool, version, range, satisfied: Bun.semver.satisfies(version ?? "", range) }).toEqual({
      tool,
      version,
      range,
      satisfied: true,
    });
  }
});
