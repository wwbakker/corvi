/** A subagent start is refused when the harness's Corvi extension is broken, so its turn cannot
 * sit `working` for ever (`src/subagents/server/readiness.ts`). */
import { expect, test } from "bun:test";
import { chmod, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import type { HarnessImplementation } from "@corvi/agents/harnesses";
import { HARNESSES } from "../src/harnesses/registry.ts";
import { testTempDir } from "@corvi/test-support/temp";
import {
  harnessProgramProblem as programProblem,
  harnessStartProblem as startProblem,
} from "../src/subagents/server/readiness.ts";

type Dirs = { readonly opencode: string; readonly antigravity: string };

const harness = (id: string): HarnessImplementation => {
  const found = HARNESSES.get(id);
  if (found === undefined) throw new Error(`no harness ${id}`);
  return found;
};
const harnessStartProblem = (id: string, dirs: Dirs | undefined): ReturnType<typeof startProblem> =>
  startProblem(harness(id), dirs);
const harnessProgramProblem = (id: string, path: string | undefined): string | undefined =>
  programProblem(harness(id), path);

const withDirs = async (body: (root: string, dirs: Dirs) => Promise<void>): Promise<void> => {
  const root = await realpath(await testTempDir("subagent-readiness"));
  const dirs: Dirs = { opencode: join(root, "opencode"), antigravity: join(root, "agy") };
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

test("a subagent is refused when its program is not on the pane's PATH, and starts once it is", () =>
  withDirs(async (root) => {
    const empty = join(root, "empty-bin");
    const bin = join(root, "bin");
    await mkdir(empty, { recursive: true });
    await mkdir(bin, { recursive: true });
    for (const program of ["agy", "opencode", "claude", "pi"]) {
      await writeFile(join(bin, program), "#!/bin/sh\n");
      await chmod(join(bin, program), 0o755);
    }
    const problem = harnessProgramProblem("antigravity", empty);
    expect(problem).toContain("`agy` is not on the pane's PATH");
    expect(problem).toContain(empty);
    expect(harnessProgramProblem("opencode", empty)).toContain("`opencode`");
    expect(harnessProgramProblem("claude", undefined)).toContain("`claude`");
    for (const harness of ["antigravity", "opencode", "claude", "pi"] as const)
      expect(harnessProgramProblem(harness, `${empty}:${bin}`)).toBeUndefined();
  }));

test("a file that is not executable is not the program", () =>
  withDirs(async (root) => {
    const bin = join(root, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "pi"), "#!/bin/sh\n");
    expect(harnessProgramProblem("pi", bin)).toContain("`pi`");
  }));
