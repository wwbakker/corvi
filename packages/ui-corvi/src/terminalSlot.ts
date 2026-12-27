/**
 * The terminal slot: what the Corvi UI needs from "a terminal for this change" (or project), without knowing
 * which terminal that is.
 *
 * The app fills it with the real pane and key reference from `@corvi/ui-terminal`
 * (`apps/web/src/main.tsx`); this package's own tests fill it with a stub. The props are declared
 * here, in this package's words, so the app's `tsc` checks that the real components fit them and
 * the two UIs' tests stay independent.
 */
import type { ComponentType } from "react";
import type { RemoteAvailabilityReasonDto } from "@corvi/contracts/availability";
import type { Platform, TextSizeChange } from "@corvi/terminals/model";

/** Where the pane sends a web link; the page decides. */
export type TerminalPaneLinks = {
  /** A left click on a link. */
  readonly click: (url: string) => void;
  /** What a left click does, in the tooltip's words; undefined when it does nothing. */
  readonly clickHint: () => string | undefined;
  /** Open in a browser tab beside the terminal, while the page can (the menu offers it then). */
  readonly openInTab?: (url: string) => void;
  /** Whether a tab can be opened now. */
  readonly canOpenInTab: () => boolean;
  /** Open in the system's browser. */
  readonly openExternal: (url: string) => void;
};

/** This device's terminal text size, in CSS pixels: the same in every pane on the page. */
export type TerminalPaneFontSize = {
  /** The size in use. */
  readonly read: () => number;
  /** Hear of every change, until the returned function is called. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Whether a change would do anything: false at a limit, or for a reset at the default. */
  readonly can: (change: TextSizeChange) => boolean;
  readonly change: (change: TextSizeChange) => void;
};

/** What the pane reads from the page around it: the monospace stack, the icon font, the text size
 * and where links go. The Corvi UI owns them, so it builds this value (`terminalPage.ts`). */
export type TerminalPaneHost = {
  /** The page's monospace stack as one CSS font-family string. */
  readonly fontFamily: () => string;
  /** Load the icon font and say whether it loaded. */
  readonly loadSymbolsFont: () => Promise<boolean>;
  readonly fontSize: TerminalPaneFontSize;
  /** Where links go. */
  readonly links?: TerminalPaneLinks;
};

/** A file dropped or pasted into the pane, on its way to the change's server. */
export type TerminalPaneUpload = {
  readonly name: string;
  readonly blob: Blob;
};

/** Whose terminal the pane shows: a change's, a project's, or a project's feedback orchestrator's.
 * Told apart by role: a change's owner names its change, the other two their project and its
 * workspace. A change's pane and a project's take the files dropped into them. */
export type TerminalPaneOwner =
  | {
      readonly role: "change";
      readonly changeId: string;
      /** Store an upload with the change, where its ptys run, and answer its path there. */
      readonly attach: (upload: TerminalPaneUpload) => Promise<string>;
    }
  | {
      readonly role: "project";
      readonly workspace: string;
      readonly project: string;
      /** Store an upload in the project's folder, and answer its path there. */
      readonly attach: (upload: TerminalPaneUpload) => Promise<string>;
    }
  /** The orchestrator's pane takes no files. */
  | { readonly role: "orchestrator"; readonly workspace: string; readonly project: string };

/** A terminal pane: one session's socket, shown while `visible`. */
export type TerminalPaneProps = {
  readonly owner: TerminalPaneOwner;
  /** The terminal socket's URL, or null while it is not known. */
  readonly url: string | null;
  /** The window's session to attach to. */
  readonly sessionId?: string | null;
  readonly error: string | null;
  /** Why the owner's workspace cannot be reached, when it cannot. */
  readonly unavailable?: RemoteAvailabilityReasonDto | null;
  readonly visible: boolean;
  /** Bumped to ask the pane to take the focus back. */
  readonly focusRequest?: number;
  /** False for a pane beside a form: being shown does not take the keyboard. Default true. */
  readonly takeFocus?: boolean;
  /** The server's platform: its key chords. */
  readonly platform: Platform;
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
