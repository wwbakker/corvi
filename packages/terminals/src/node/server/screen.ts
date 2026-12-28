/**
 * The server-owned screen: a headless xterm per `(sessionId, incarnation)`, fed every host byte
 * and serialized to a page on attach.
 *
 * The page no longer owns the buffer. The host's 4 MiB replay ring still holds only incremental,
 * cursor-addressed bytes, so a continuously updating full-screen window left a reattaching page
 * redrawing its update block on a blank screen — a renderer-side snapshot cadence has nothing
 * to snapshot while output never goes idle. A second emulator on the server costs ~12 bytes a
 * cell (`Uint32Array(3 * cols)`), ~7–15 MB at the 5,000-row default, and makes a resume exact.
 *
 * `write` takes the host byte offset the chunk starts at, and the screen reports the offset it
 * has applied, so an attach can serialize a consistent screen and resume the live bytes after it.
 * `serialize` appends an absolute-cursor correction and `\e[?25h`: the serialize addon emits DEC
 * modes (bracketed paste among them) but not DECTCEM, so a cursor a full-screen program hid would
 * otherwise stay hidden. A screen larger than the cap serializes to its most recent rows with a
 * `truncated` flag, never to the empty string: the empty result means a genuinely empty screen.
 *
 * Boundary: the screen content is exact while the store holds it. After a server restart the hub
 * seeds the stored screen and attaches the host from its offset; if the host's ring has already
 * evicted past that offset there is a gap (see `./session.ts` for the policy). A gap reprint is
 * issued after the snapshot and is best-effort: a program that does not repaint on `SIGWINCH`
 * leaves the torn view until its next full paint. The serialize addon restores the text and the
 * modes it knows, not every parser state, and the offset can fall mid-escape, so "exact" is
 * screen-content exact rather than byte-exact.
 */
import { createRequire } from "node:module";
import { SerializeAddon } from "@xterm/addon-serialize";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import type { Terminal as XTerm } from "@xterm/headless";
import { SNAPSHOT_MAX_BYTES } from "./snapshots.ts";

// `@xterm/headless` ships CommonJS, and Node's ESM named-export detection does not see its
// exports, so it is loaded through `require`; the typings come from the package directly.
const require = createRequire(import.meta.url);
const { Terminal } = require("@xterm/headless") as {
  readonly Terminal: new (options: {
    readonly cols: number;
    readonly rows: number;
    readonly scrollback?: number;
    /** The serialize addon reads `buffer.normal`, and the grapheme addon `unicode`: proposed APIs. */
    readonly allowProposedApi?: boolean;
    readonly logLevel?: "off";
  }) => XTerm;
};

/** The scrollback the page used to keep; the server keeps the same so a resume is indistinguishable. */
export const SCREEN_SCROLLBACK = 5000;

const SHOW_CURSOR = "\x1b[?25h";

export type ScreenSnapshot = {
  /** The serialized screen, replayable into a fresh xterm. Only a genuinely empty screen is "". */
  readonly data: string;
  /** The host byte offset the screen has applied; live bytes resume from here. */
  readonly offset: number;
  /** The screen exceeded the cap and `data` is the most recent rows that fit, not the whole
   * scrollback. `data` is never "" when this is true, so a truncated screen is never mistaken for
   * an empty one (a blank page, or a store entry to drop). */
  readonly truncated: boolean;
};

/** A screen as plain text, one string a row as drawn: a long line the terminal wrapped is several
 * rows. Trailing spaces are dropped, and so are the blank rows under the last one drawn. */
export type ScreenText = {
  readonly cols: number;
  readonly rows: number;
  /** The rows just above the screen, oldest first: at most as many as were asked for. */
  readonly scrollback: readonly string[];
  /** The rows on the screen. */
  readonly screen: readonly string[];
  /** How many rows there are above the screen, read or not. */
  readonly scrollbackRows: number;
};

export type Screen = {
  readonly cols: number;
  readonly rows: number;
  /** Rows currently in the buffer, including scrollback. A cheap memory measure: no serialization. */
  readonly bufferRows: number;
  /** Of `bufferRows`, the rows above the viewport. */
  readonly scrollbackRows: number;
  /** Feed host bytes at the offset they start at. Bytes must arrive in order. The parser queues what
   * it has not reached, and throws once 50 MB wait: `onApplied` is called when these bytes have
   * parsed, so the caller can bound what it feeds. Not called for bytes still queued at `dispose`. */
  write(bytes: Uint8Array, seq: number, onApplied?: () => void): void;
  /** Load a stored serialized screen and set the host offset it covers. The bytes are the store's
   * replay, not host bytes; the offset is the host offset they represent, so a host attach can
   * resume from it. */
  seed(data: string, offset: number): void;
  /** Resolve once the parser has applied every byte before `seq`, or the screen is disposed. */
  whenApplied(seq: number): Promise<void>;
  /** The parsed screen, its offset, and the corrections a fresh xterm needs to show it. */
  serialize(): ScreenSnapshot;
  /** The parsed screen as text, with up to `scrollback` rows above it. Changes nothing. */
  text(scrollback: number): ScreenText;
  resize(cols: number, rows: number): void;
  /** Let the screen go. `whenApplied` no longer waits, then or later: nothing more will apply. */
  dispose(): void;
};

/** `\e[{row};{col}H`, the cursor the serialized screen should be left at: the addon's relative
 * moves assume the target has the same geometry, so an explicit position is unambiguous. */
const absoluteCursor = (term: XTerm): string =>
  `\x1b[${term.buffer.active.cursorY + 1};${term.buffer.active.cursorX + 1}H`;

/** The serialize addon re-emits `mouseTrackingMode` (`?1002h`) but has no branch for the mouse
 * *encoding*, so a fresh xterm replaying the snapshot would fall back to the legacy DEFAULT (X10)
 * encoding and route mouse input through `onBinary` even though the program enabled SGR. Re-assert
 * the encoding the screen actually holds; DEFAULT needs nothing. `activeEncoding` has no public
 * API, so it is read through the private core in this one place. */
const mouseEncoding = (term: XTerm): string => {
  if (term.modes.mouseTrackingMode === "none") return "";
  const { activeEncoding } = (
    term as unknown as { readonly _core: { readonly coreMouseService: { readonly activeEncoding: string } } }
  )._core.coreMouseService;
  if (activeEncoding === "SGR") return "\x1b[?1006h";
  if (activeEncoding === "SGR_PIXELS") return "\x1b[?1016h";
  return "";
};

/** One headless emulator at the page's grid. */
export const makeScreen = (size: { readonly cols: number; readonly rows: number }): Screen => {
  const term = new Terminal({
    cols: size.cols,
    rows: size.rows,
    scrollback: SCREEN_SCROLLBACK,
    allowProposedApi: true,
    // xterm logs its whole parser state for every invalid sequence. A binary printed to the terminal
    // has hundreds of thousands, and writing them out is far slower than parsing.
    logLevel: "off",
  });
  const addon = new SerializeAddon();
  term.loadAddon(addon);
  // How many columns a character takes, counted as the page and the Blood window count it: a line
  // that fills its row would otherwise wrap differently when the screen is sent again.
  term.loadAddon(new UnicodeGraphemesAddon());

  /** The host offset of the last byte the parser has applied. Monotonic: a ring byte that lands
   * behind an earlier (seeded) offset must not pull it back, or the regressed high-water would be
   * persisted and the next resume would replay bytes already covered. */
  let applied = 0;
  let disposed = false;
  let waiters: { readonly atLeast: number; readonly resolve: () => void }[] = [];

  /** Wake the attach waits whose bytes have now parsed. */
  const settle = (): void => {
    if (waiters.length === 0) return;
    const ready = waiters.filter((waiter) => applied >= waiter.atLeast);
    if (ready.length === 0) return;
    waiters = waiters.filter((waiter) => applied < waiter.atLeast);
    for (const waiter of ready) waiter.resolve();
  };

  return {
    get cols(): number {
      return term.cols;
    },
    get rows(): number {
      return term.rows;
    },
    get bufferRows(): number {
      return term.buffer.active.length;
    },
    get scrollbackRows(): number {
      return term.buffer.active.baseY;
    },
    write: (bytes, seq, onApplied) => {
      // The parser is asynchronous; the callback is where the offset and the attach waits move.
      // Monotonic: the gap policy can land ring bytes behind a seeded offset, and those must not
      // pull the applied offset back (the screen still draws them, the offset just stays ahead).
      term.write(bytes, () => {
        applied = Math.max(applied, seq + bytes.length);
        settle();
        onApplied?.();
      });
    },
    seed: (data, offset) => {
      // The seed is a screen replay, not host bytes: apply it, then claim the host offset it
      // covers so a later attach resumes exactly from there. Monotonic for the same reason as
      // `write`: a seed applied after a ring chunk must not pull the offset back either.
      term.write(data, () => {
        applied = Math.max(applied, offset);
        settle();
      });
    },
    whenApplied: (seq) => {
      if (disposed || applied >= seq) return Promise.resolve();
      return new Promise((resolve) => {
        waiters.push({ atLeast: seq, resolve });
      });
    },
    serialize: () => {
      const bytes = (text: string): number => new TextEncoder().encode(text).length;
      const draw = (scrollback: number): string => {
        const serialized = addon.serialize({ scrollback });
        return serialized === ""
          ? ""
          : `${serialized}${mouseEncoding(term)}${absoluteCursor(term)}${SHOW_CURSOR}`;
      };
      const full = draw(SCREEN_SCROLLBACK);
      // A screen larger than the cap is trimmed to its most recent rows, with a bounded number of
      // estimate passes rather than one re-serialize per row. `data` is never "" for a screen that
      // has content: the trimmed draw can come back empty when all content is in the dropped
      // scrollback, so the full draw is the floor. That keeps the empty sentinel meaning
      // "genuinely empty" only — a blank page or a store entry to drop must not be a truncation.
      let rows = SCREEN_SCROLLBACK;
      let data = full;
      let truncated = false;
      if (bytes(data) > SNAPSHOT_MAX_BYTES) {
        truncated = true;
        for (let pass = 0; pass < 4 && bytes(data) > SNAPSHOT_MAX_BYTES && rows > 0; pass++) {
          const perRow = bytes(data) / Math.max(1, rows);
          rows = Math.max(0, Math.min(rows - 1, Math.floor((SNAPSHOT_MAX_BYTES / perRow) * 0.95)));
          data = draw(rows);
        }
        if (data === "") data = full;
      }
      return { data, offset: applied, truncated };
    },
    text: (scrollback) => {
      const buffer = term.buffer.active;
      const rowsBetween = (from: number, to: number): string[] =>
        Array.from({ length: to - from }, (_, index) =>
          (buffer.getLine(from + index)?.translateToString(true) ?? "").trimEnd(),
        );
      const drawn = rowsBetween(buffer.baseY, buffer.baseY + term.rows);
      return {
        cols: term.cols,
        rows: term.rows,
        scrollback: rowsBetween(Math.max(0, buffer.baseY - scrollback), buffer.baseY),
        screen: drawn.slice(0, drawn.findLastIndex((row) => row !== "") + 1),
        scrollbackRows: buffer.baseY,
      };
    },
    resize: (cols, rows) => term.resize(cols, rows),
    dispose: () => {
      disposed = true;
      term.dispose();
      const waiting = waiters;
      waiters = [];
      for (const waiter of waiting) waiter.resolve();
    },
  };
};
