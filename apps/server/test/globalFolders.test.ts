/** What a server says when the folders of Corvi's old Global configuration are still beside the
 * config file: that they are not read and how to convert them, touching nothing. */
import { afterAll, expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { reportGlobalFolders } from "../src/config-files/server/globalFolders.ts";
import { captureErrors, rememberEnv, runEffect, testTempDir } from "./helpers.ts";

const restoreEnv = rememberEnv("CORVI_CONFIG");
const own = await testTempDir("global-folders");
process.env.CORVI_CONFIG = join(own, "config.json");

afterAll(async () => {
  restoreEnv();
  await rm(own, { recursive: true, force: true });
});

test("folders left from Global are said, with how to convert them, and stay as they are", async () => {
  // What a converted or a new machine has says nothing.
  await mkdir(join(own, "workspaces", "client"), { recursive: true });
  await mkdir(join(own, "global-retired", "actions"), { recursive: true });
  using quiet = captureErrors();
  await runEffect(reportGlobalFolders);
  expect(quiet.lines).toEqual([]);

  await mkdir(join(own, "actions"));
  await mkdir(join(own, "harnesses"));
  await writeFile(join(own, "actions", "mine.md"), "mine\n");
  using errors = captureErrors();
  await runEffect(reportGlobalFolders);
  expect(errors.lines).toHaveLength(1);
  expect(errors.lines[0]).toContain("actions/, harnesses/ are from an older Corvi and not read");
  expect(errors.lines[0]).toContain("commit 7583bd51");
  expect((await readdir(own)).sort()).toEqual(["actions", "global-retired", "harnesses", "workspaces"]);
  expect(await readFile(join(own, "actions", "mine.md"), "utf8")).toBe("mine\n");
});
