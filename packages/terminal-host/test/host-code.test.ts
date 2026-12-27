import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

/** The host's own checks: its types, its lints and the tests in `host/src/*_tests.blood`. */
test("the host's code passes its own checks", async () => {
  const script = fileURLToPath(new URL("../src/node/build.ts", import.meta.url));
  const checks = Bun.spawn(["bun", script, "--test"], { stdout: "pipe", stderr: "pipe" });
  const [said, failed, code] = await Promise.all([
    new Response(checks.stdout).text(),
    new Response(checks.stderr).text(),
    checks.exited,
  ]);
  if (code !== 0) throw new Error(`${said}${failed}`);
  expect(said + failed).toMatch(/\bfailed=0\b/);
}, 120_000);
