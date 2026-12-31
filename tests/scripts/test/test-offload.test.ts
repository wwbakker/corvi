import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { outcomeOf, WITH_GIT } from "../../../scripts/test-offload.ts";

test("a job without the runner's own result says nothing about the tests", () => {
  expect(outcomeOf(0, "scripts/test-run.ts: passed")).toBe("passed");
  expect(outcomeOf(1, "(fail) one\nscripts/test-run.ts: FAILED (exit 1)")).toBe("FAILED");
  expect(outcomeOf(255, "the machine was lost")).toBe("no result");
});

test("a job has a repository with a commit of the files it got", async () => {
  const folder = await testTempDir("offload-git");
  try {
    await Bun.write(join(folder, "a file"), "");
    const job = Bun.spawnSync(["sh", "-c", `${WITH_GIT} git ls-tree --name-only HEAD`], { cwd: folder });
    expect([job.exitCode, job.stdout.toString()]).toEqual([0, "a file\n"]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
