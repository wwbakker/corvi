/**
 * What the pane needs from the page that mounts it. The page owns the font stack, the icon font
 * and where a device's preferences are kept; the pane only reads and writes through these.
 */
/** Where the pane sends a web link; the page decides. */
export type TerminalLinks = {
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

/** This device's terminal text size, in CSS pixels. The page keeps it and sets its limits. */
export type TerminalFontSize = {
  readonly min: number;
  readonly max: number;
  readonly initial: number;
  /** The size in use: a whole number within the limits. */
  readonly read: () => number;
  readonly save: (size: number) => void;
};

export type TerminalPage = {
  /** The page's monospace stack as one CSS font-family string: xterm takes a string, not `var()`.
   * Read when a terminal is created. */
  readonly fontFamily: () => string;
  /** Load the page's icon font and say whether it loaded. The WebGL renderer caches a glyph drawn
   * before the font arrived as a box, so the pane redraws once this answers true. */
  readonly loadSymbolsFont: () => Promise<boolean>;
  readonly fontSize: TerminalFontSize;
  /** Where links go. Absent: a click opens a link in a new browser window. */
  readonly links?: TerminalLinks;
};
