/** The harness contract and its registry (`@corvi/agents/harnesses`): what Corvi does with each
 * program a pane runs, and which programs there are. */
export {
  PROVIDER_CREDENTIALS,
  type CopySessions,
  harnessRegistry,
  variablesSet,
  type AskedProgram,
  type AskedState,
  type AwayEntry,
  type AwaySessions,
  type AwayState,
  type GeneratedAway,
  type GenerateOptions,
  type GeneratedEnvironmentSupport,
  type HarnessImplementation,
  type HarnessLaunch,
  type HarnessRegistry,
  type MachineState,
  type PaneContext,
  type OwnSkillFolders,
  type PaneTools,
  type ProfileVariablesInput,
  type SkillsFolderFile,
  type SkillsSupport,
  type SubagentLaunchInput,
  type TranscriptCopies,
  type TranscriptScope,
  type TranscriptStore,
  type TrustInput,
  type WindowCommandInput,
} from "./contract.ts";
export { typedTurn } from "../harness.ts";
export { firstMessageWord, pastable, shellWord } from "./shell.ts";
export type { GlobalExtension, GlobalExtensionName } from "./globalExtension.ts";
