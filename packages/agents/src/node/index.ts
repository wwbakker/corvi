/** The OS half of the agents package: where the shipped subagent profiles are, and what the
 * harness implementations share (transcript files, atomic writes, the global extension links,
 * Corvi's MCP server for a pane).
 * Discovery reads the profile files on the server (by their `.subagent.md` and `.harness.md`
 * extensions, anywhere in a root) and merges them with the pure rules
 * (`../subagentProfileDiscovery`, `../harnessProfileDiscovery`). */
import { fileURLToPath } from "node:url";

/** Where the shipped profiles live: the package's own `builtins/`, read-only files in the same
 * format as user files. */
export const builtinSubagentProfilesDir = (): string =>
  fileURLToPath(new URL("../../builtins/", import.meta.url));

export * from "./instance.ts";
export { CORVI_MCP_SERVER, corviMcpEnvironment } from "./corviMcp.ts";
export { transcriptsLayer, type IdentifiedTranscriptStore } from "./transcripts.ts";
export {
  defaultExtensionDirs,
  describeExtensionProblem,
  extensionDirsEnv,
  extensionLinked,
  extensionsLinkedInto,
  inspectGlobalExtension,
  resolvesWithin,
  type ExtensionDirs,
  type ExtensionInspection,
  type GlobalExtension,
  type GlobalExtensionName,
} from "./globalExtensions.ts";
export { AtomicWriteError, keyedLock, writeFileAtomic } from "./atomicFiles.ts";
export { SkillsDeliveryError, writeSkillsDelivery } from "./skillsDelivery.ts";
export {
  attempt,
  copySessionFiles,
  describe,
  entriesOf,
  firstLineOf,
  headOf,
  isMissing,
  modifiedAt,
  relocateFoundSessions,
  relocateSessionFiles,
  sessionsFromFiles,
  withDirectoryInJson,
  type FoundSession,
} from "./transcriptFiles.ts";
export { homeFilesIn, localMcpServers } from "./localFiles.ts";
