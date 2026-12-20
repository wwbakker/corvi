/** The harness-profile server's public face for the modules that launch panes: the change's
 * discovery and pane environments, plus the resolver a create and a reopen share.
 *
 * The pages and routes read `./views.ts` and `./choices.ts` directly; keeping this
 * surface small keeps the launch contract readable. */
export {
  harnessProfileDiscoveryFor,
  resolvePaneHarnessProfile,
  resolveSubagentHarnessProfile,
  selectedHarnessProfileKey,
  type PaneHarnessProfileSelection,
  type SubagentHarnessProfileDecision,
} from "./selection.ts";
export {
  subagentHarnessProfileDecisions,
  subagentHarnessProfileLaunch,
  type SubagentHarnessProfileOutcome,
  type SubagentHarnessProfileSubject,
  userHarnessProfileLaunch,
  withWarningsLine,
  type EnvironmentLaunch,
} from "./env.ts";
export { trustLaunch } from "./trust.ts";
export { implementationOf, requireImplementation, turnsTypedIntoPane } from "./implementation.ts";
