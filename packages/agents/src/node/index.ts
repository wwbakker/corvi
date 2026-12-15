/** The OS half of the agents package: where the shipped profiles are, and the harness adapters.
 * Discovery reads the profile files on the server (by their `.subagent.md` and `.harness.md`
 * extensions, anywhere in a root) and merges them with the pure rules
 * (`../subagentProfileDiscovery`, `../harnessProfileDiscovery`). */
import { fileURLToPath } from "node:url";

/** Where the shipped profiles live: the package's own `builtins/`, read-only files in the same
 * format as user files. */
export const builtinSubagentProfilesDir = (): string =>
  fileURLToPath(new URL("../../builtins/", import.meta.url));

/** Where the built-in harnesses live: `pi`, `pi-bare`, `opencode`, `claude` and `antigravity`, the
 * only chain ends. */
export const builtinHarnessProfilesDir = (): string =>
  fileURLToPath(new URL("../../builtins/harnesses/", import.meta.url));

export * from "./instance.ts";
export { CLAUDE_PLUGIN_DIRS_ENV, claudePluginDirs, corviClaudePluginDir } from "./claudePlugin.ts";
export { claudeAccountEnvironment, trustClaudeDirectory } from "./claudeTrust.ts";
export {
  CORVI_MCP_SERVER,
  CORVI_MCP_TIMEOUT_MS,
  OPENCODE_CONFIG_CONTENT_ENV,
  corviMcpEnvironment,
  opencodeConfigContent,
  opencodeModelEnvironment,
} from "./opencodeConfig.ts";
export {
  baseAgentDir,
  corviExtensionDir,
  generateEnvironment,
  homeSkillsDir,
  previewEnvironment,
  type GeneratedEnvironment,
  type GenerateEnvironmentOptions,
  type PreparedEnvironment,
} from "./environmentGeneration.ts";
export {
  claudeProjectsRoot,
  claudeProjectsRoots,
  nodeOpencodeCli,
  opencodeDatabase,
  opencodeIfUsed,
  piSessionRoots,
  transcriptsLayer,
  type OpencodeCli,
} from "./transcripts.ts";
export {
  GLOBAL_EXTENSIONS,
  defaultExtensionDirs,
  describeExtensionProblem,
  extensionDirsEnv,
  extensionLinked,
  extensionsLinkedInto,
  globalExtensionOf,
  inspectGlobalExtension,
  resolvesWithin,
  type ExtensionDirs,
  type ExtensionInspection,
  type GlobalExtensionName,
} from "./globalExtensions.ts";
