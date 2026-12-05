/**
 * The terminal slot: what the Corvi UI needs from "a terminal for this change", without knowing
 * which terminal that is.
 *
 * The app fills it with the real pane and key reference from `@corvi/ui-terminal`
 * (`apps/web/src/main.tsx`); this package's own tests fill it with a stub. The props are declared
 * here, in this package's words, so the app's `tsc` checks that the real components fit them and
 * the two UIs' tests stay independent.
 */
import type { ComponentType } from "react";
import type { RemoteAvailabilityReasonDto } from "@corvi/contracts/availability";
import type { Platform } from "@corvi/terminals/model";

/** What the pane reads from the page around it: the monospace stack, the icon font and this
 * device's preferences. The Corvi UI owns all three, so it builds this value (`terminalPage.ts`). */
export type TerminalPaneHost = {
  /** The page's monospace stack as one CSS font-family string. */
  readonly fontFamily: () => string;
  /** Load the icon font and say whether it loaded. */
  readonly loadSymbolsFont: () => Promise<boolean>;
  /** This device's preference under `key`, or null when none was set. */
  readonly getPref: (key: string) => string | null;
  readonly setPref: (key: string, value: string) => void;
};

/** A file dropped or pasted into the pane, on its way to the change's server. */
export type TerminalPaneUpload = {
  readonly name: string;
  readonly blob: Blob;
};

/** The change's terminal pane: one session's socket, shown while `visible`. */
export type TerminalPaneProps = {
  readonly changeId: string;
  /** The terminal socket's URL, or null while it is not known. */
  readonly url: string | null;
  /** The window's session to attach to. */
  readonly sessionId?: string | null;
  readonly error: string | null;
  /** Why the change's workspace cannot be reached, when it cannot. */
  readonly unavailable?: RemoteAvailabilityReasonDto | null;
  readonly visible: boolean;
  /** Bumped to ask the pane to take the focus back. */
  readonly focusRequest?: number;
  /** The server's platform: its key chords. */
  readonly platform: Platform;
  /** Store an upload with the change and answer its path there. */
  readonly attach: (upload: TerminalPaneUpload) => Promise<string>;
  readonly page: TerminalPaneHost;
};

/** The terminal's key reference, a modal dialog. */
export type CheatSheetProps = {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly platform: Platform;
};

/** The terminal the app composes into the change page. */
export type TerminalSlot = {
  readonly Pane: ComponentType<TerminalPaneProps>;
  readonly CheatSheet: ComponentType<CheatSheetProps>;
};
