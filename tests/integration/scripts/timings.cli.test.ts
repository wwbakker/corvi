import { test, expect } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testTempDir } from "../helpers.ts";

/**
 * `scripts/timings.ts merge` as CI's `timings` job runs it: a missing base or recording is not a
 * failure, and only files that are still test files are kept.
 */

const SCRIPT = join(import.meta.dir, "../../../scripts/timings.ts");

const merge = (args: readonly string[]): { code: number | null; stderr: string } => {
  const result = Bun.spawnSync(["bun", SCRIPT, ...args], { stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, stderr: result.stderr.toString() };
};

test("merge overlays recordings on a missing base, skips a missing recording, and prunes", async () => {
  const dir = await testTempDir("timings-merge");
  try {
    const into = join(dir, "into.json");
    const recording = join(dir, "recording.json");
    const here = "tests/integration/scripts/timings.cli.test.ts";
    writeFileSync(recording, JSON.stringify({ version: 1, files: { [here]: 12, "gone.test.ts": 5 } }));
    const result = merge(["merge", into, recording, join(dir, "missing.json")]);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("missing.json, skipped");
    expect(JSON.parse(readFileSync(into, "utf8"))).toEqual({ version: 1, files: { [here]: 12 } });

    // A garbage base is empty too.
    writeFileSync(into, "not json");
    expect(merge(["merge", into, recording]).code).toBe(0);
    expect(JSON.parse(readFileSync(into, "utf8")).files).toEqual({ [here]: 12 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a malformed invocation exits 2 with the usage", () => {
  for (const args of [[], ["merge"], ["pull", "extra"], ["nonsense"]]) {
    const refused = merge(args);
    expect({ args, code: refused.code }).toEqual({ args, code: 2 });
    expect(refused.stderr).toContain("usage: scripts/timings.ts");
  }
});
