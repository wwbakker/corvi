/** Lint rejects `budget(…)` as a test timeout: the `bun:test` preload (scripts/test-timeouts.ts)
 * already scales every test and hook timeout, so one written through `budget` would be scaled
 * twice. A wait's `budget(…)` inside a test body is not a test timeout and stays allowed. */
import { expect, test } from "bun:test";
import { lintReports } from "./lint-probe.ts";

/** How often the double-scaling rule reports one line of test code. */
const doubleScalingReports = (line: string): Promise<number> =>
  lintReports(
    "corvi(no-scaled-test-timeout)",
    "tests/probe.test.ts",
    `import { test } from "bun:test";\nimport { budget } from "@corvi/test-support/wait";\nconst body = (): void => {};\n${line}\n`,
  );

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
