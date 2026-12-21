import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { testTempDir } from "../helpers.ts";

/** CI's install of Chromium's packages (`scripts/ci-chromium.sh`), with a `bunx` that fails as often
 * as a test asks and a `sleep` that does not. */
let root = "";

beforeAll(async () => {
  root = await testTempDir("ci-chromium");
  const program = async (name: string, body: string): Promise<void> => {
    await writeFile(join(root, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(root, name), 0o755);
  };
  await program("sleep", "exit 0");
  await program("bunx", `echo "$*" >> "$CALLS"; [ "$(wc -l < "$CALLS")" -gt "$FAILURES" ]`);
});

afterAll(async () => {
  if (root !== "") await rm(root, { recursive: true, force: true });
});

const install = async (
  failures: number,
): Promise<{ readonly code: number; readonly output: string; readonly calls: readonly string[] }> => {
  const calls = join(root, `calls-${failures}`);
  const run = Bun.spawn([resolve("scripts/ci-chromium.sh"), "install-deps", "chromium"], {
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH ?? ""}`,
      CALLS: calls,
      FAILURES: String(failures),
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  const output = await new Response(run.stdout).text();
  return { code: await run.exited, output, calls: (await readFile(calls, "utf8")).trim().split("\n") };
};

const CALL = "playwright install-deps chromium";

test("an install that works is run once", async () => {
  expect(await install(0)).toEqual({ code: 0, output: "", calls: [CALL] });
});

test("a failed install is tried again, and says what package sources there were", async () => {
  const { code, output, calls } = await install(1);
  expect({ code, calls }).toEqual({ code: 0, calls: [CALL, CALL] });
  expect(output).toContain("attempt 1 failed; this runner's package sources:");
});

test("an install that keeps failing fails the step after three attempts", async () => {
  const { code, output, calls } = await install(9);
  expect({ code, calls }).toEqual({ code: 1, calls: [CALL, CALL, CALL] });
  expect(output).toContain("attempt 3 failed; this runner's package sources:");
});
