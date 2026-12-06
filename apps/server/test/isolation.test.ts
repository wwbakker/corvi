import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { configPath } from "../src/workspace/server/index.ts";
import { root } from "../src/change/server/store.ts";
import { isRunToken } from "@corvi/test-support/temp";
import { Effect } from "effect";
import { testTempBase } from "@corvi/test-support/temp";
import { claudeGlobalConfigFile } from "@corvi/agents/claude-trust";
import { defaultExtensionDirs, opencodeDatabase, piSessionRoots } from "@corvi/agents/node";

/**
 * The tripwire under the isolation itself.
 *
 * `scripts/test-isolation.ts` (wired in `bunfig.toml`) points the product's path resolution at a
 * per-run temp root whenever the wrapper has not already. This asserts the wiring held in the
 * process this file runs in — every worker, every way of running the suite — because the failure
 * mode is a test writing someone's real config, and that is worth a loud line of its own. The
 * paths are exactly the ones whose "else" case is a directory in someone's home.
 */
test("the suite runs against its own tree, never the user's", async () => {
  expect(resolve(configPath())).not.toBe(resolve(join(homedir(), ".config", "corvi", "config.json")));
  expect(resolve(root())).not.toBe(resolve(join(homedir(), "corvi", "changes")));
  // Archiving copies agent sessions: the stores it reads are the run's, not the user's.
  const realPi = resolve(join(homedir(), ".pi"));
  for (const sessions of await Effect.runPromise(piSessionRoots()))
    expect(resolve(sessions).startsWith(realPi)).toBe(false);
  expect(resolve(opencodeDatabase())).not.toBe(
    resolve(join(homedir(), ".local", "share", "opencode", "opencode.db")),
  );
  // Starting claude writes workspace trust into Claude Code's configuration: the run's, not the user's.
  expect(
    resolve(claudeGlobalConfigFile(process.env, homedir())).startsWith(`${resolve(testTempBase())}/`),
  ).toBe(true);
  // Corvi's global agent extension links: a server inspects them, and the app repoints them.
  const dirs = defaultExtensionDirs();
  for (const dir of [dirs.opencode, dirs.antigravity])
    expect(resolve(dir).startsWith(`${resolve(testTempBase())}/`)).toBe(true);
  // And the run is attributable: its token is the shape scripts/clean-test.ts reads, so a
  // crashed run's resources can be swept without touching a live one's.
  expect(isRunToken(process.env.CORVI_TEST_RUN ?? "")).toBe(true);
});
