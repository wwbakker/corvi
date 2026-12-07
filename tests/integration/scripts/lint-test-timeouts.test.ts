/** Lint rejects `budget(…)` as a test timeout: the `bun:test` preload (scripts/test-timeouts.ts)
 * already scales every test and hook timeout, so one written through `budget` would be scaled
 * twice. A wait's `budget(…)` inside a test body is not a test timeout and stays allowed. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { ESLint } from "eslint";

const root = join(import.meta.dir, "..", "..", "..");
const eslint = new ESLint({ cwd: root });

/** The messages of the double-scaling rule for one line of test code, linted as a test file. */
const doubleScalingReports = async (line: string): Promise<number> => {
  const source = `import { test } from "bun:test";\nimport { budget } from "@corvi/test-support/wait";\nconst body = (): void => {};\n${line}\n`;
  const [result] = await eslint.lintText(source, { filePath: join(root, "tests", "probe.test.ts") });
  return (result?.messages ?? []).filter((message) => message.message.includes("plain literal")).length;
};

test.each([
  ['test("a", body, budget(30_000));'],
  ['test("a", body, { timeout: budget(30_000) });'],
  ['test("a", budget(30_000), body);'],
  ["beforeAll(body, budget(30_000));"],
  ['test.skip("a", body, budget(30_000));'],
  ['test.concurrent.skip("a", body, budget(30_000));'],
  ['test.skipIf(true)("a", body, budget(30_000));'],
  ['test.serial.skipIf(true)("a", body, budget(30_000));'],
  ['test.skipIf(true).only("a", body, budget(30_000));'],
  ['test.skipIf(true).each([1])("a", body, budget(30_000));'],
])(
  "rejects %s",
  async (line) => {
    expect(await doubleScalingReports(line)).toBe(1);
  },
  30_000,
);

test.each([
  ['test("a", body, 30_000);'],
  ['test("a", body, { timeout: 30_000 });'],
  ['test("a", async () => { await new Promise((resolve) => setTimeout(resolve, budget(1_000))); }, 30_000);'],
])(
  "allows %s",
  async (line) => {
    expect(await doubleScalingReports(line)).toBe(0);
  },
  30_000,
);
