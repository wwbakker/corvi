/** The plugin folders a pane names to Claude Code (`CLAUDE_CODE_PLUGIN_DIRS`). That the folder is
 * a plugin Claude Code loads is `integrations/claude/test/claudePlugin.test.ts`'s. */
import { expect, test } from "bun:test";
import { delimiter } from "node:path";

import { claudePluginDirs } from "../src/node/plugin.ts";

test("a pane names Corvi's plugin first, keeps the user's own folders, and never names it twice", () => {
  const plugin = "/corvi/integrations/claude";
  expect(claudePluginDirs(undefined, plugin)).toBe(plugin);
  expect(claudePluginDirs("", plugin)).toBe(plugin);
  expect(claudePluginDirs(`/mine${delimiter}${plugin}`, plugin)).toBe(`${plugin}${delimiter}/mine`);
});
