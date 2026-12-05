/**
 * What the pane needs from the page that mounts it. The page owns the font stack, the icon font
 * and where a device's preferences are kept; the pane only reads and writes through these.
 */
export type TerminalPage = {
  /** The page's monospace stack as one CSS font-family string: xterm takes a string, not `var()`.
   * Read when a terminal is created. */
  readonly fontFamily: () => string;
  /** Load the page's icon font and say whether it loaded. The WebGL renderer caches a glyph drawn
   * before the font arrived as a box, so the pane redraws once this answers true. */
  readonly loadSymbolsFont: () => Promise<boolean>;
  /** This device's preference under `key`, or null when none was set. */
  readonly getPref: (key: string) => string | null;
  readonly setPref: (key: string, value: string) => void;
};
