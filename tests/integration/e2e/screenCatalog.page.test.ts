import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { browserAvailable } from "@corvi/test-support/browser";
import { withoutPaneVariables } from "@corvi/test-support/isolation";
import { testTempBase } from "@corvi/test-support/temp";

const REPO = join(import.meta.dir, "..", "..", "..");
const usable = await browserAvailable();

/** Run `bun run screens` with `args`, as a run of its own: the script takes away every root of its
 * run token when it ends, which must not be the suite's. */
const screens = async (args: readonly string[]): Promise<{ code: number; output: string }> => {
  const token = `${Date.now().toString(36)}.scr${process.pid.toString(36)}`;
  const run = Bun.spawn(["bun", "scripts/screens/screens.ts", ...args], {
    cwd: REPO,
    env: { ...withoutPaneVariables(process.env), CORVI_TEST_RUN: token },
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const [code, out, err] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    return { code, output: `${out}\n${err}` };
  } finally {
    if (run.exitCode === null) {
      run.kill("SIGINT");
      await run.exited;
    }
    await rm(join(testTempBase(), `corvi-${token}.pid`), { force: true });
  }
};

/** The screenshot catalog waits for selectors and opens files its fixture must hold, and nothing
 * else in the suite reads either: a change that moved one was found by the next person to take a
 * picture. This walks every surface the fixture can show against the real server. */
test.skipIf(!usable)(
  "every surface of the screenshot catalog still arrives",
  async () => {
    const { code, output } = await screens(["--check"]);
    // The findings name the surface and what it waited for, so they are the failure's message.
    if (code !== 0) throw new Error(`bun run screens --check failed (${code}):\n${output}`);
    expect(output).toContain("surfaces checked");
  },
  240_000,
);

test("the check takes nothing that belongs to a comparison", async () => {
  for (const args of [
    ["--check", "--fail-on-diff"],
    ["--check", "--against", "HEAD"],
  ]) {
    const { code, output } = await screens(args);
    expect(code).toBe(2);
    expect(output).toContain("--check compares nothing");
  }
});
