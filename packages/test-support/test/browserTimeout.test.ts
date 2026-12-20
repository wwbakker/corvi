import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { browserAvailable } from "@corvi/test-support/browser";

/** What a test's timeout does to the rest of its file: Bun ends every process the file started, its
 * browser among them. Run for real, in a `bun test` of its own (`fixtures/timeout.fixture.ts`). */
const usable = await browserAvailable();
const fixture = fileURLToPath(new URL("./fixtures/timeout.fixture.ts", import.meta.url));

const runFixture = async (
  browser: "file" | "plain",
): Promise<{ readonly passed: number; readonly failed: readonly string[]; readonly output: string }> => {
  const run = Bun.spawn(["bun", "test", fixture], {
    env: { ...process.env, FIXTURE_BROWSER: browser, CORVI_TEST_ARTIFACTS: undefined },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  const output = out + err;
  // Counted from the summary: Bun leaves the passes' own lines out in an agent's shell.
  const passed = Number(/^ *(\d+) pass$/m.exec(output)?.[1]);
  const failed = [...output.matchAll(/^\(fail\) (\w+)/gm)].map(([, name]) => name ?? "");
  return { passed, failed, output };
};

test.skipIf(!usable)(
  "with a file's browser, a test that times out is the only failure",
  async () => {
    const { passed, failed, output } = await runFixture("file");
    expect({ passed, failed }).toEqual({ passed: 3, failed: ["hangs"] });
    expect(output).toContain("starting another");
  },
  90_000,
);

test.skipIf(!usable)(
  "with a plain browser, each later test says an earlier one timed out",
  async () => {
    const { passed, failed, output } = await runFixture("plain");
    expect({ passed, failed }).toEqual({ passed: 1, failed: ["hangs", "after", "last"] });
    // The errors' own lines: on GitHub Actions, Bun repeats each error in an annotation.
    expect(output.match(/^BrowserGoneError: the browser has ended/gm)?.length).toBe(2);
  },
  90_000,
);
