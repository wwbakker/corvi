/** Lint rejects an async `expect` nobody awaits: it is a promise, so the test would go on, and might
 * end, before the check has run. */
import { expect, test } from "bun:test";
import { lintReports } from "./lint-probe.ts";

/** How often the rule reports one line of a test's body. */
const droppedReports = (line: string): Promise<number> =>
  lintReports(
    "corvi(await-async-expect)",
    "tests/probe.test.ts",
    `import { expect, test } from "bun:test";\nconst work = async (): Promise<number> => 1;\ntest("a", async () => {\n  ${line}\n});\n`,
  );

test.each([
  ["expect(work()).rejects.toThrow();"],
  ["expect(work()).resolves.toBe(1);"],
  ["expect(work()).resolves.not.toBe(2);"],
  ["expect(async () => work()).toThrow();"],
  ["expect(async () => work()).not.toThrow();"],
  ["expect(async function () { return work(); }).toThrowError();"],
  ["expect.soft(work()).resolves.toBe(1);"],
])(
  "rejects %s",
  async (line) => {
    expect(await droppedReports(line)).toBe(1);
  },
  30_000,
);

test.each([
  ["await expect(work()).rejects.toThrow();"],
  ["await expect(work()).resolves.not.toBe(2);"],
  ["expect(await work()).toBe(1);"],
  ["await expect(async () => work()).not.toThrow();"],
  ["expect(() => work()).toBeDefined();"],
  ["expect(() => JSON.parse('1')).not.toThrow();"],
  ["const calls = { rejects: [1], resolves: new Set() }; calls.rejects.push(2); calls.resolves.clear();"],
])(
  "allows %s",
  async (line) => {
    expect(await droppedReports(line)).toBe(0);
  },
  30_000,
);
