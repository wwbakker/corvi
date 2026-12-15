/** Corvi's Claude Code plugin (`integrations/claude`) and how a pane loads it.
 *
 * Claude Code loads a plugin folder named in `CLAUDE_CODE_PLUGIN_DIRS` (path-delimited, the
 * environment twin of `--plugin-dir`), so every Corvi pane names this checkout's plugin there.
 * Any `claude` started in a pane — a harness window, an action, one typed into a shell — reports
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

/** The plugin folders a pane gets: Corvi's first, then whatever the environment already named,
 * without naming Corvi's twice. */
export const claudePluginDirs = (
  existing: string | undefined,
  plugin: string = corviClaudePluginDir(),
): string =>
  [plugin, ...(existing ?? "").split(delimiter).filter((dir) => dir !== "" && dir !== plugin)].join(
    delimiter,
  );
