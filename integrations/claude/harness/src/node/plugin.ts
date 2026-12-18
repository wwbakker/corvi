/** Corvi's Claude Code plugin (`integrations/claude`) and how a pane loads it.
 *
 * Claude Code loads a plugin folder named in `CLAUDE_CODE_PLUGIN_DIRS` (path-delimited, the
 * environment twin of `--plugin-dir`), so every Corvi pane names this checkout's plugin there.
 * Any `claude` started in a pane — a harness window, a script, one typed into a shell — reports
 * to Corvi, and nothing is installed into `~/.claude`. Outside a Corvi pane the variable is not
 * set and Claude Code is untouched. */
import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";

/** The environment variable Claude Code reads its session-only plugin folders from. */
export const CLAUDE_PLUGIN_DIRS_ENV = "CLAUDE_CODE_PLUGIN_DIRS";

/** This checkout's Claude Code plugin. Resolved from this module, like the Pi extension, so it
 * works in development, in the installed app (which runs the checkout) and on a remote machine
 * (which runs its own). */
export const corviClaudePluginDir = (): string =>
  // `integrations/claude`, the program side of this harness, without a trailing separator.
  fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");

/** The plugin folders a pane gets: Corvi's first, then the pane's Corvi skills (a plugin folder of
 * its own, `corvi-skills`), then whatever the environment already named, without naming either
 * twice. */
export const claudePluginDirs = (
  existing: string | undefined,
  options: { readonly plugin?: string; readonly skillsDir?: string } = {},
): string => {
  const plugin = options.plugin ?? corviClaudePluginDir();
  const ours = [plugin, ...(options.skillsDir === undefined ? [] : [options.skillsDir])];
  const others = (existing ?? "").split(delimiter).filter((dir) => dir !== "" && !ours.includes(dir));
  return [...ours, ...others].join(delimiter);
};

/** The plugin a pane's Corvi skills folder is to Claude Code: its name is the namespace the skills
 * are shown under (`corvi-skills:review`), beside Corvi's own plugin (`corvi`). */
export const CORVI_SKILLS_PLUGIN = "corvi-skills";

/** The manifest that makes a pane's skills folder a plugin (`skills/` is a plugin's skills). */
export const corviSkillsPluginManifest = {
  path: ".claude-plugin/plugin.json",
  content: `${JSON.stringify(
    {
      name: CORVI_SKILLS_PLUGIN,
      version: "0.0.0",
      description: "Corvi's skills for this pane: the workspace's and the change's repositories'.",
    },
    null,
    2,
  )}\n`,
} as const;
