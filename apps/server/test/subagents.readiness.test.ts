/** A subagent start is refused when the harness's Corvi extension is broken, so its turn cannot
 * sit `working` for ever (`src/subagents/server/readiness.ts`). */
import { expect, test } from "bun:test";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import type { ExtensionDirs } from "@corvi/agents/node";
import { testTempDir } from "@corvi/test-support/temp";
import { harnessStartProblem } from "../src/subagents/server/readiness.ts";

const withDirs = async (body: (root: string, dirs: ExtensionDirs) => Promise<void>): Promise<void> => {
  const root = await realpath(await testTempDir("subagent-readiness"));
  const dirs: ExtensionDirs = { opencode: join(root, "opencode"), antigravity: join(root, "agy") };
  await mkdir(dirs.opencode, { recursive: true });
  await mkdir(dirs.antigravity, { recursive: true });
  try {
    await body(root, dirs);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("an agy subagent is refused while its plugin link dangles, with the fix", () =>
  withDirs(async (root, dirs) => {
    await symlink(join(root, "removed", "plugin"), join(dirs.antigravity, "corvi"));
    const problem = await Effect.runPromise(harnessStartProblem("antigravity", dirs));
    expect(problem).toContain("Antigravity plugin is not installed");
    expect(problem).toContain("bun run extension:install:antigravity");
    expect(problem).toContain("never reach Corvi");
  }));

test("an agy subagent starts once the plugin is installed", () =>
  withDirs(async (root, dirs) => {
    const plugin = join(root, "checkout", "plugin");
    await mkdir(plugin, { recursive: true });
    await writeFile(join(plugin, "plugin.json"), "{}");
    await writeFile(join(plugin, "hooks.json"), "{}");
    await symlink(plugin, join(dirs.antigravity, "corvi"));
    expect(await Effect.runPromise(harnessStartProblem("antigravity", dirs))).toBeUndefined();
  }));

test("an opencode subagent is refused without its plugin; claude and pi need none", () =>
  withDirs(async (_root, dirs) => {
    expect(await Effect.runPromise(harnessStartProblem("opencode", dirs))).toContain(
      "bun run extension:install:opencode",
    );
    expect(await Effect.runPromise(harnessStartProblem("claude", dirs))).toBeUndefined();
    expect(await Effect.runPromise(harnessStartProblem("pi", dirs))).toBeUndefined();
  }));

test("a process that manages no global extensions checks none", async () => {
  expect(await Effect.runPromise(harnessStartProblem("antigravity", undefined))).toBeUndefined();
});
