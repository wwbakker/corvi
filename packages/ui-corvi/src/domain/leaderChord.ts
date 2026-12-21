/** The leader chord, `Ctrl+Space`, as a plain predicate: the page reads it from its own keys
 * (packages/ui-corvi/src/app-root/keyboard/leader.tsx), and the desktop app from the keys of a
 * browser tab, which never reach the page (apps/desktop/src/electron/webview.ts). */

/** The parts of a key press the chord is read from. */
export type LeaderKey = {
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
};

/** `Ctrl+Space` exactly: any other modifier held leaves the chord to whoever else wants it. */
export const isLeaderChord = (event: LeaderKey): boolean =>
  event.code === "Space" && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
