/**
 * The terminal module's public face: the window registry over host sessions (`windows.ts`) and
 * the pure presentation (`presenter.ts`).
 *
 * The pty bridge (`@corvi/terminals/node/session`) is deliberately **not** re-exported here: it is
 * the socket boundary, and importing it would drag node-pty into every server consumer of
 * `listWindows`. The files that speak the socket directly (`terminals/routes.ts`, `server.ts`)
 * import it as a leaf instead.
 *
 * `attachments.ts` stores the files a page drops or pastes into a terminal.
 *
 * The module knows sessions, not changes: every entry point takes the windows' owner (`./owner.ts`:
 * a change, or a workspace's orchestrator) and, where a path is involved, the directory its caller
 * computed.
 */
export {
  listWindows,
  allWindows,
  endedRuns,
  setupRuns,
  newWindow,
  newWindowHere,
  activeHostPane,
  ensureActiveHostWindow,
  selectWindowById,
  moveWindow,
  renameWindow,
  splitPane,
  closePane,
  closeWindow,
  focusPane,
  stopHostTerminals,
  newSubagentWindow,
  subagentWindowEnv,
  killHostWindow,
  endedSubagents,
  liveSubagents,
  terminalSocketPath,
  type EndedSubagent,
  type LiveSubagent,
} from "./windows.ts";
export type { SetupRun } from "./window-reads.ts";
export { PlacementRefused, placementFor } from "./placing.ts";
export { workerInfos } from "./workerInfos.ts";
export { containerAsSeenBy } from "./containerProfiles.ts";
export { inRestartGrace } from "./restart-grace.ts";
export { changeOwner, orchestratorOwner, type TerminalOwner } from "./owner.ts";
export { presentWindow, type PresentedWindow } from "./presenter.ts";
export { storeAttachment } from "./attachments.ts";
export { typeIntoSession } from "./typing.ts";
export {
  agentOfSession,
  idleAtPrompt,
  livePanes,
  markState,
  onWaiting,
  type LivePane,
  type WaitingReport,
} from "./status.ts";
