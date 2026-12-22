/** What of Claude Code's state does not go to another machine as it is. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { AwayEntry } from "@corvi/agents/harnesses";
import { asRecord } from "@corvi/agents/transcripts";

/** The login's file. On macOS claude keeps it in the keychain, and there is no file to carry. */
export const claudeLogin = (config: string, platform: NodeJS.Platform): AwayEntry => ({
  from: join(config, ".credentials.json"),
  as: ".credentials.json",
  follows: true,
  ...(platform === "darwin" ? { keptApart: true } : {}),
});

/** The files under the home directory a settings command names, however it spells the home. */
const homeFilesOf = (command: string, home: string): readonly string[] =>
  command
    .split(/[\s"'=;|&()]+/)
    .filter((word) => ["~/", "$HOME/", "${HOME}/", `${home}/`].some((start) => word.startsWith(start)));

const commandsIn = (value: unknown): readonly string[] => {
  if (Array.isArray(value)) return value.flatMap(commandsIn);
  const record = asRecord(value);
  if (record === undefined) return [];
  return Object.entries(record).flatMap(([key, inner]) =>
    key === "command" && typeof inner === "string" ? [inner] : commandsIn(inner),
  );
};

/** What the user's `settings.json` asks for that is not on the other machine: its plugins, whose
 * records name this machine's paths, and hooks that run a file of this home directory. */
export const claudeNotCarried = async (config: string, home: string): Promise<readonly string[]> => {
  const text = await readFile(join(config, "settings.json"), "utf8").catch(() => "{}");
  let settings: Record<string, unknown>;
  try {
    settings = asRecord(JSON.parse(text)) ?? {};
  } catch {
    // claude says itself what is wrong with it.
    return [];
  }
  const plugins = Object.entries(asRecord(settings.enabledPlugins) ?? {})
    .filter(([, enabled]) => enabled !== false)
    .map(([name]) => `the plugin ${name}`);
  const files = commandsIn([settings.hooks, settings.statusLine]).flatMap((command) =>
    homeFilesOf(command, home),
  );
  return [...plugins, ...[...new Set(files)].map((file) => `${file}, which a hook or the status line runs`)];
};
