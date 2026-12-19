/**
 * The change module's public face for the server: the pure edit rule, the store, and one file
 * per operation. Routes and other core modules enter here; the module's own files import each
 * other (and the store) directly, which is what keeps this barrel cycle-free.
 *
 * The client half is the page's (`@corvi/ui-corvi`) and is not re-exported here: a server barrel
 * pulled into the browser bundle would drag the filesystem and the CLIs with it.
 */
export { applyPatch } from "../model.ts";

export {
  root,
  archiveRoot,
  changePairs,
  type ChangeRoots,
  CORE_SIDECARS,
  changeDir,
  archiveDir,
  readChange,
  currentDirOf,
  writeChange,
  writeChangeAt,
  readSidecar,
  writeSidecar,
  listExtensionFiles,
  readExtensionFile,
  writeExtensionFile,
  setExtensionData,
  listChanges,
  listChangesStrict,
} from "./store.ts";

export { factsFor, type ChangeFacts } from "./facts.ts";

export { createChange, discardNewChange, type CreateChangeInput } from "./create.ts";

export {
  completeChange,
  completionOf,
  progressOf,
  verdict,
  type Completion,
  type CompletionReason,
  type CompletionRefusal,
} from "./complete.ts";

export { cancelChange, type Cancelled, type NeedsForce } from "./cancel.ts";

export { reopenChange, type Reopened, type RestoredShelf } from "./reopen.ts";

export { refreshTitles } from "./titles.ts";

export { describeChange, prDescription } from "./description.ts";

export { branchFor, PLAN_FILE, slugFor } from "@corvi/changes/record";
