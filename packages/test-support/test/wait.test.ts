import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { until, waitFor } from "@corvi/test-support/wait";

let written: string[];
let stderr: ReturnType<typeof spyOn>;

beforeEach(() => {
  written = [];
  stderr = spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  stderr.mockRestore();
});

test("a wait that runs out names its caller, what it wanted and what it last read", async () => {
  const last = await until(async () => "1", "2", 50, 10);
  expect(last).toBe("1");
  expect(written).toHaveLength(1);
  expect(written[0]).toContain("until: gave up after 50ms at ");
  expect(written[0]).toContain("wait.test.ts:");
  expect(written[0]).toContain('wanted "2", last read "1"');
});

test("a wait through waitFor names the test line, not waitFor", async () => {
  await expect(waitFor("a fact", async () => false, 30)).rejects.toThrow("timed out waiting for a fact");
  expect(written).toHaveLength(1);
  expect(written[0]).toContain("wait.test.ts:");
});

test("a wait that is met logs nothing", async () => {
  let reads = 0;
  expect(await until(async () => ++reads >= 3, true, 1_000, 5)).toBe(true);
  expect(written).toEqual([]);
});

test("a long value is cut short", async () => {
  await until(async () => "x".repeat(1_000), "y", 10, 5);
  expect(written[0]?.length).toBeLessThan(500);
  expect(written[0]).toContain("…");
});
