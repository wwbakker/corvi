/** The plugin folders a pane names to Claude Code (`CLAUDE_CODE_PLUGIN_DIRS`). That the folder is
 * a plugin Claude Code loads is `integrations/claude/test/claudePlugin.test.ts`'s. */
import { expect, test } from "bun:test";
import { delimiter } from "node:path";

import { claudePluginDirs } from "../src/node/plugin.ts";

test("a pane names Corvi's plugin first, keeps the user's own folders, and never names it twice", () => {
  const plugin = "/corvi/integrations/claude";
  expect(claudePluginDirs(undefined, { plugin })).toBe(plugin);
  expect(claudePluginDirs("", { plugin })).toBe(plugin);
  expect(claudePluginDirs(`/mine${delimiter}${plugin}`, { plugin })).toBe(`${plugin}${delimiter}/mine`);
});

test("a pane's Corvi skills folder follows Corvi's plugin, once, before the user's own folders", () => {
  const plugin = "/corvi/integrations/claude";
  const skillsDir = "/state/harnesses/c/skills/abc";
  expect(claudePluginDirs(undefined, { plugin, skillsDir })).toBe(`${plugin}${delimiter}${skillsDir}`);
  expect(claudePluginDirs(`${skillsDir}${delimiter}/mine`, { plugin, skillsDir })).toBe(
    [plugin, skillsDir, "/mine"].join(delimiter),
  );
});

test("every pane's claude gets the pane's skills folder as a plugin, namespaced corvi-skills", async () => {
  const { claude } = await import("../src/node/index.ts");
  const { corviSkillsPluginManifest, CORVI_SKILLS_PLUGIN } = await import("../src/node/plugin.ts");
  const env = claude.paneEnvironment({}, { ownSubagents: true, mcpEnvironment: {}, skillsDir: "/s/abc" });
  expect((env["CLAUDE_CODE_PLUGIN_DIRS"] ?? "").split(delimiter).slice(1)).toEqual(["/s/abc"]);
  const without = claude.paneEnvironment({}, { ownSubagents: true, mcpEnvironment: {} });
  expect((without["CLAUDE_CODE_PLUGIN_DIRS"] ?? "").split(delimiter)).toHaveLength(1);
  // The folder is a plugin by the manifest Claude Code reads.
  expect(claude.skills?.folderFiles).toEqual([corviSkillsPluginManifest]);
  expect(JSON.parse(corviSkillsPluginManifest.content)).toMatchObject({ name: CORVI_SKILLS_PLUGIN });
  expect(corviSkillsPluginManifest.path).toBe(".claude-plugin/plugin.json");
  // Claude Code cannot hide its own skills, nor take a profile's skills section for its own.
  expect(claude.skills?.canHideOwn).toBe(false);
});
