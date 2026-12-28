import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../../scripts/blood-fields.ts", import.meta.url));

test("the window's fields of the configuration are those of the packages", async () => {
  const check = Bun.spawn([process.execPath, SCRIPT, "--check"], { stdout: "ignore", stderr: "pipe" });
  // When this fails: bun scripts/blood-fields.ts
  expect(await new Response(check.stderr).text()).toBe("");
  expect(await check.exited).toBe(0);
});
