/**
 * How each change's Files tab was left: what its right side showed, and which tab of its left side
 * was open. Module state on purpose, as `app-root/remember.ts` is: the tab is drawn anew each time it
 * is come back to, and finds this; a reload forgets it.
 */
import type { Focus } from "./FocusPane.tsx";

/** The left side's tabs: what is uncommitted, and the file browser. */
export type ListTab = "git" | "files";

export type FilesTabState = { readonly focus: Focus | null; readonly tab: ListTab };

const UNSEEN: FilesTabState = { focus: null, tab: "git" };

/** `changeKey(source, changeId)` → how its tab was left. */
const states = new Map<string, FilesTabState>();

/** How a change's Files tab was left: on Git with nothing shown, the first time. */
export const filesTabOf = (changeKey: string): FilesTabState => states.get(changeKey) ?? UNSEEN;

/** Note how a change's Files tab is now. */
export const seeFilesTab = (changeKey: string, state: FilesTabState): void => {
  states.set(changeKey, state);
};

/** Part of `forgetChange`. */
export const forgetFilesTab = (changeKey: string): void => {
  states.delete(changeKey);
};
