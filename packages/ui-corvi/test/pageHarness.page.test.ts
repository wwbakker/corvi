import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { browserAvailable } from "@corvi/test-support/browser";

/**
 * The page harness fails a test whose page asked the fake for something it had no answer to
 * (`test/page/harness.ts`, its `afterEach`), and does not count a request the test's own handler
 * refused. Every page test leans on that to notice a read nobody answers, and nothing in a page
 * test can see it from the inside: a harness that stopped failing would look like a green suite.
 * So the two cases run here in a `bun test` of their own (`fixtures/unansweredRequests.ts`), and
 * this reads what that run reported.
 */
const usable = await browserAvailable();

test.skipIf(!usable)(
  "a page test fails on a request nothing answered, naming it, and not on one its handler refused",
  async () => {
    const run = Bun.spawn(["bun", "test", "./test/fixtures/unansweredRequests.ts"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);
    const report = `${out}\n${err}`;
    expect(code).not.toBe(0);
    expect(report).toContain("the fake had no answer for GET /api/nothing-answers-this");
    expect(report).toContain("(fail) asks for what nothing answers");
    expect(report).not.toContain("(fail) asks for what its own handler refuses");
    expect(report).toMatch(/\b1 pass\b/);
    expect(report).toMatch(/\b1 fail\b/);
  },
  120_000,
);
