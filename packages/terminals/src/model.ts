/**
 * The terminal's pure vocabulary, shared by the page and the server: the sequences a terminal
 * cannot encode by itself, and the option names a command window carries.
 *
 * Everything here is deliberately self-contained — no imports, no closure, no runtime — because
 * these are facts about keyboards rather than about either half, and keeping them here is what
 * lets the page and the tests speak the same language.
 */
import type { RunnerTargetDto } from "@corvi/contracts/runners";

/** Which desktop the server runs on, as one word. "other" gets the macOS bindings: it is an
 * unsupported platform, and macOS is the UI's fallback. */
export type Platform = "mac" | "linux" | "other";

/** The part of KeyboardEvent the key tests read, so the tests can pass a plain object. */
type Keyish = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
};

/** The CSI u sequences for the Enters a terminal cannot encode: `ESC [ 1 3 ; <modifier> u`.
 * Modifiers are a bitfield above 1: shift 1, alt 2, ctrl 4.
 *
 * xterm.js encodes Enter as a plain carriage return whatever modifier is held — it implements
 * neither the legacy encoding for shift-Enter nor the modern one — so the page sends the sequence
 * itself. Plain Enter, alt-Enter and anything with the command key are left to xterm, which
 * encodes those correctly. */
const CSI_U: Record<string, string> = {
  shift: "\x1b[13;2u",
  ctrl: "\x1b[13;5u",
  "shift-ctrl": "\x1b[13;6u",
};

export const csiuFor = (e: Keyish): string | undefined => {
  if (e.key !== "Enter" || e.metaKey || e.isComposing) return undefined;
  const held = [e.shiftKey && "shift", e.ctrlKey && "ctrl"].filter(Boolean).join("-");
  return CSI_U[held];
};

/** What a text-size chord asks for. */
export type TextSizeChange = "larger" | "smaller" | "reset";

/** The text size a Cmd/Ctrl chord asks for, or undefined when the event is not one.
 *
 * The typed character decides, so the numpad and layouts that keep `+` or `-` elsewhere work. The
 * US positions count where the layout types no ASCII character there (AZERTY's `0` needs Shift, and
 * the key alone types `à`); one that does may be the shell's, as Dvorak's Ctrl+[ is Escape. Shift is part of a chord only where it types the `+`: Ctrl+Shift+- is Ctrl+_, readline's
 * undo, and belongs to the shell. Alt never is: Ctrl+Alt is AltGr. */
export const textSizeChord = (e: Keyish & { readonly code: string }): TextSizeChange | undefined => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return undefined;
  if (e.key === "+") return "larger";
  if (e.shiftKey) return undefined;
  if (e.key === "=") return "larger";
  if (e.key === "-") return "smaller";
  if (e.key === "0") return "reset";
  if (/^[ -~]$/.test(e.key)) return undefined;
  if (e.code === "Equal") return "larger";
  if (e.code === "Minus") return "smaller";
  if (e.code === "Digit0") return "reset";
  return undefined;
};

/** The window facts a window set by Corvi's command wrapper carries: what it is running, how it
 * ended, and whether its ending wants the user. This vocabulary is the terminal package's own —
 * as `@agent_status` is the agents package's — so the wrapper that writes it and the presenter
 * that reads it share these names and nobody hardcodes a spelling.
 *
 * The host keeps them with the session: a session that ends takes them along (a crashed run
 * leaves nothing stale), and a kept window holds them for the presenter. */
export const COMMAND_LABEL_OPTION = "@corvi_command";
export const COMMAND_EXIT_OPTION = "@corvi_exit";
export const COMMAND_NOTIFY_OPTION = "@corvi_notify";

/** One command's outcome, as the process layer reports it. Exit codes are data: a missing host
 * or a killed session are normal answers here. */
export type CommandFailure = {
  readonly message: string;
  readonly stderr: string;
  readonly exitCode: number;
};

/** Whether a command's window stays when the command ends: always, never, or only when it failed. */
export type KeepOpen = boolean | "on-failure";

/** Whether a command's end wants the user: whenever it ends, never, or only when it fails. */
export type Notify = boolean | "on-failure";

/** How a session ended, as the host reports it. */
export type SessionEnd = {
  readonly exitCode?: number;
  readonly signal?: number;
};

/** Whether a session ended by itself with exit code 0. One ended by a signal did not, and neither did
 * one whose exit code is unknown. */
export const endedWell = (end: SessionEnd): boolean => end.exitCode === 0 && (end.signal ?? 0) === 0;

/** What a window running one command does when it ends. `keepOpen` freezes it over its output
 * instead of closing it with the command; `announce` records what ran and how it ended, with
 * `notify` marking the ending as wanting the user (`"on-failure"`: only a failed one). `cwd` forces the working directory (a subagent
 * runs in its own directory). */
export type NewWindowOptions = {
  readonly keepOpen?: KeepOpen;
  readonly announce?: {
    readonly label: string;
    readonly notify: Notify;
  };
  readonly cwd?: string;
  /** Whether the new window becomes the active tab, or stays in the background for work that is
   * not the user's current attention (a script, a subagent). Defaults to background. */
  readonly intent?: "activate" | "background";
  /** Where the change env is seeded from when `cwd` is a checkout: the change's own directory. */
  readonly envDir?: string;
  /** The harness profile key this window's environment was generated for. */
  readonly harness?: string;
  /** The agent program this window launches directly (a harness id), as distinct
   * from a plain shell that merely inherits a harness environment. */
  readonly agent?: string;
  /** The agent session this window is opened to resume: the harness, and the id it resumes it by. */
  readonly agentSession?: { readonly harness: string; readonly sessionId: string };
  /** Extra environment for the window's panes, merged over the change's own. */
  readonly env?: Record<string, string>;
  /** Where the window is asked to run, over what the change and the settings say. */
  readonly runner?: RunnerTargetDto;
  /** Set on a run of a script that sets a new worktree up (`onCreate`), so a change's agent can be
   * told where its setup is. `key` names the script's file, `label` is what it is called. */
  readonly setup?: { readonly key: string; readonly label: string };
};
