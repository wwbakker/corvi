import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { configPath } from "../src/workspace/server/index.ts";
import { archiveRoot, root } from "../src/change/server/store.ts";
import { isRunToken, testTempBase, testTempDir } from "@corvi/test-support/temp";
import { Effect } from "effect";
import { stateDir, workspacesDataDir } from "@corvi/configuration/node";
import { HARNESSES } from "../src/harnesses/registry.ts";
import { claudeGlobalConfigFile } from "@corvi/claude-harness/node";
import { opencodeDatabase } from "@corvi/opencode-harness/node";
import { piSessionRoots } from "@corvi/pi-harness/node";
import { defaultExtensionDirs } from "@corvi/agents/node";
import { commitIn, runSh, runShResult, withEnv } from "./helpers.ts";

/**
 * The tripwire under the isolation itself.
 *
 * `scripts/test-isolation.ts` (wired in `bunfig.toml`) points the product's path resolution at a
 * per-run temp root whenever the wrapper has not already. This asserts the wiring held in the
 * process this file runs in — every worker, every way of running the suite — because the failure
 * mode is a test writing someone's real config, and that is worth a loud line of its own. The
 * paths are exactly the ones whose "else" case is a directory in someone's home, and each must lie
 * under the test temp base: "not the default path" would miss a location the shell exported.
 */
const inTestTemp = (path: string): boolean => {
  // As written and resolved: macOS's `/tmp` is a link to `/private/tmp`, and a fixture's
  // `useOwnChangeRoot` names its roots by their real path.
  const base = testTempBase();
  const real = ((): string => {
    try {
      return realpathSync(base);
    } catch {
      return base;
    }
  })();
  return [base, real].some((one) => resolve(path).startsWith(`${resolve(one)}/`));
};

test("the suite runs against its own tree, never the user's", async () => {
  expect(inTestTemp(configPath())).toBe(true);
  expect(inTestTemp(root())).toBe(true);
  expect(inTestTemp(archiveRoot())).toBe(true);
  // Pid-files, logs and terminal snapshots; and what the machine keeps per workspace.
  expect(inTestTemp(stateDir())).toBe(true);
  expect(inTestTemp(workspacesDataDir())).toBe(true);
  // Archiving copies agent sessions: the stores it reads are the run's, not the user's.
  const piRoots = await Effect.runPromise(piSessionRoots());
  expect(piRoots.length).toBeGreaterThan(0);
  for (const sessions of piRoots) expect(inTestTemp(sessions)).toBe(true);
  expect(inTestTemp(opencodeDatabase())).toBe(true);
  // Starting claude writes workspace trust into Claude Code's configuration: the run's, not the user's.
  expect(inTestTemp(claudeGlobalConfigFile(process.env, homedir()))).toBe(true);
  // Corvi's global agent extension links: a server inspects them, and the app repoints them.
  const dirs = Object.values(defaultExtensionDirs(HARNESSES.globalExtensions));
  expect(dirs.length).toBeGreaterThan(0);
  for (const dir of dirs) expect(inTestTemp(dir)).toBe(true);
  // And the run is attributable: its token is the shape scripts/clean-test.ts reads, so a
  // crashed run's resources can be swept without touching a live one's.
  expect(isRunToken(process.env.CORVI_TEST_RUN ?? "")).toBe(true);
});

test("a commit without an identity fails here as it does in CI, and runSh says so", async () => {
  const repo = join(await testTempDir("git-identity"), "repo");
  await runSh(["git", "init", "-q", repo]);
  await Bun.write(join(repo, "a.txt"), "a\n");
  await runSh(["git", "add", "."], repo);

  const bare = ["git", "commit", "-m", "nobody's"];
  const thrown = await runSh(bare, repo).then(
    () => "committed",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  // The command, where it ran and git's own words.
  expect(thrown).toContain("git commit -m nobody's exited with code 128");
  expect(thrown).toContain(repo);
  expect(thrown).toContain("auto-detection is disabled");
  // The same failure as an answer, for a test that expects one.
  expect((await runShResult(bare, repo)).code).toBe(128);

  await commitIn(repo, "with the test identity");
  expect((await runSh(["git", "log", "--format=%an %s"], repo)).stdout).toBe("t with the test identity");
});

test("withEnv refuses to unset an agent store without a home of the test's own", async () => {
  const before = process.env.CLAUDE_CONFIG_DIR;
  let ran = false;
  const refused = await withEnv({ CLAUDE_CONFIG_DIR: undefined }, () => {
    ran = true;
  }).then(
    () => "applied",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(refused).toContain("CLAUDE_CONFIG_DIR");
  expect(refused).toContain("HOME");
  expect(ran).toBe(false);
  expect(process.env.CLAUDE_CONFIG_DIR).toBe(before);

  // An empty value is unset too, for claude and for Corvi.
  expect(await withEnv({ PI_CODING_AGENT_DIR: "" }, () => "applied").catch(() => "refused")).toBe("refused");

  // With a home of its own the patch applies, and everything comes back.
  const seen = await withEnv({ CLAUDE_CONFIG_DIR: undefined, HOME: "/nowhere/home" }, () => ({
    config: process.env.CLAUDE_CONFIG_DIR,
    home: process.env.HOME,
  }));
  expect(seen).toEqual({ config: undefined, home: "/nowhere/home" });
  expect(process.env.CLAUDE_CONFIG_DIR).toBe(before);
});
