/** What of Claude Code's state does not go to another machine as it is. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { AwayEntry } from "@corvi/agents/harnesses";
import { homeFilesIn, localMcpServers } from "@corvi/agents/node";
import { asRecord } from "@corvi/agents/transcripts";

/** The login's file. On macOS claude keeps it in the keychain, and there is no file to carry. */
export const claudeLogin = (config: string, platform: NodeJS.Platform): AwayEntry => ({
  from: join(config, ".credentials.json"),
  as: ".credentials.json",
  follows: true,
  ...(platform === "darwin" ? { keptApart: true } : {}),
});

const commandsIn = (value: unknown): readonly string[] => {
  if (Array.isArray(value)) return value.flatMap(commandsIn);
  const record = asRecord(value);
  if (record === undefined) return [];
  return Object.entries(record).flatMap(([key, inner]) =>
    key === "command" && typeof inner === "string" ? [inner] : commandsIn(inner),
  );
};

/** What Claude Code is logged in with from the environment, before the login it stored, and what
 * makes it use another account's service. */
export const CLAUDE_CREDENTIALS: readonly string[] = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_VERTEX",
];

/** A JSON file's object; an empty one when it cannot be read: claude says itself what is wrong. */
const objectIn = async (path: string): Promise<Record<string, unknown>> => {
  try {
    return asRecord(JSON.parse(await readFile(path, "utf8"))) ?? {};
  } catch {
    return {};
  }
};

/** What the user's configuration asks for that is not on the other machine: its plugins, whose
 * records name this machine's paths, and hooks and MCP servers that run a file of this home
 * directory. */
export const claudeNotCarried = async (
  config: string,
  globalConfig: string,
  home: string,
): Promise<readonly string[]> => {
  const settings = await objectIn(join(config, "settings.json"));
  const plugins = Object.entries(asRecord(settings.enabledPlugins) ?? {})
    .filter(([, enabled]) => enabled !== false)
    .map(([name]) => `the plugin ${name}`);
  const files = commandsIn([settings.hooks, settings.statusLine]).flatMap((command) =>
    homeFilesIn(command, home),
  );
  return [
    ...plugins,
    ...[...new Set(files)].map((file) => `${file}, which a hook or the status line runs`),
    ...localMcpServers((await objectIn(globalConfig)).mcpServers, home),
  ];
};
