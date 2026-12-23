import type { HarnessId } from "./transcripts.ts";

/** The longest name a window can be given. The wire schema, the registry's writer and reader, and
 * the page's field all cap at it. */
export const WINDOW_TITLE_MAX = 120;

/** The most rows above the screen one read of a pane can ask for, and what is kept of a pane whose
 * session ended. */
export const SCREEN_MAX_LINES = 1000;

/** A session an agent has open in one of a window's panes: the harness it belongs to, and the id that
 * harness resumes it by. */
export type OpenAgentSession = {
  readonly pane: string;
  readonly harness: HarnessId;
  readonly sessionId: string;
};

/** The raw facts about one window — synthesized from the host session that backs it — before
 * anyone says what to call it. */
export type RawWindow = {
  index: number;
  name: string;
  /** A name you gave the window from its tab. It replaces the label the presenters compose; the
   * pane count of a split window still follows it. It belongs to the window, not to the shell in
   * it. */
  title?: string;
  /** What the terminal in the window calls itself: the pty's newest `OSC 0`/`1`/`2` title, which a
   * shell's prompt sets to the directory it is in and a running program sets to its own name. A
   * fallback for the base, after `place`: a prompt that sets a title usually announces its cwd too,
   * and the cwd is what stays put while a command takes the title over. */
  terminalTitle?: string;
  /** Where the window is now, named relative to its change (`corvi`, `corvi/packages/terminals`):
   * the directory the shell announced with `OSC 7`, which moves as you `cd`. The base of the
   * label, before the title and `directory`, which is where the window was opened. */
  place?: string;
  /** What is running in the active pane: zsh, nvim, gradle, ... */
  command: string;
  active: boolean;
  /** Output arrived since you last looked at it. */
  activity: boolean;
  /** Directory of the active pane: which repository the window is in, which is usually what
   * you want to know about it. */
  directory: string;
  /** Whether the name is one you gave it: a labelled host window is named; a plain shell is
   * named by its directory. */
  named: boolean;
  /** The window facts a presenter reads, by name ("@agent_status" → "working"). */
  options: Record<string, string>;
  /** The window id (`w-…`): opaque and stable across reordering, unlike the index. The page
   * attaches to `activePane`, which for a single-pane window is the same string. */
  id: string;
  /** The window's pane session ids, in order. */
  readonly panes: readonly string[];
  /** The focused pane's session id. */
  readonly activePane: string;
  /** Whether this window is a Corvi subagent (a host session carrying `subagentId`). A subagent
   * waits for its orchestrator, not the user; the presenter suppresses its attention. */
  subagent?: boolean;
  /** Where the window runs, when that is not this machine itself. */
  runner?: WindowRunner;
  /** Its worker cannot be reached now. */
  unreachable?: boolean;
  /** The harness its Pi environment belongs to, when the pane runs under one. */
  harness?: string;
  /** The agent program this pane was launched directly as (e.g. `"antigravity"`, `"pi"`), so the
   * window presents as an idle agent before its reporter publishes `@agent_status`. */
  agent?: string;
  /** The directory the pane's shell is in now, when the host can read it. */
  cwd?: string;
  /** The same directory as the page shows it: relative to the change when the pane is inside it,
   * the absolute path when it is not. `place` is the short form a name is composed from; this one
   * has to tell two windows' places apart, so it keeps the whole path it was given. */
  where?: string;
  /** The agent sessions open in its live panes, as far as their reporters said. */
  agentSessions?: readonly OpenAgentSession[];
};

/** How a window is presented. The first presenter that answers a field wins; fields left out
 * come from the next presenter, and the core's defaults last. The label is composed by the
 * core (from `running`), so a presenter that only says what is running still gets a good
 * name. */
export type WindowPresentation = {
  /** Override the composed name entirely. */
  label?: string;
  /** What is running in it, said the way a person would: "pi working", "opencode waiting", "nvim". */
  running?: string;
  /** One line about what is happening, for a tooltip or a status bar. */
  detail?: string;
  /** Which icon to draw — a name the page knows ("terminal", "agent"); unknown names fall
   * back to the terminal glyph. */
  icon?: string;
  /** The icon's colour: "ok" when it is working, "idle" at a prompt. */
  state?: "ok" | "idle";
  /** Whether this counts as work happening (the overview's terminals fact). */
  busy?: boolean;
  /** Whether the agent in this window is working right now — the agent-only signal, unlike
   * `busy`, which also counts plain commands. Absent for a window no agent speaks for. */
  working?: boolean;
  /** Whether an agent speaks for this window at all: the explicit "only agents" fact, so a
   * consumer need not guess from `icon` or `running`. */
  agent?: boolean;
  /** Whether this window wants the user now — what notifications are made of. The core only
   * sees the edge into it; the presenter owns what it means and when it clears. */
  attention?: boolean;
  /** Why the window wants the user, when the agent said: its turn is `done`, or it is blocked on
   * your `input`. Only meaningful with `attention`. */
  attentionReason?: AttentionReason;
  /** A line of the presenter's own words to carry beside the name: an agent can say what it
   * just answered, instead of only that it stopped. */
  note?: string;
};

/** Why a window wants the user: its agent's turn is `done`, or the agent is blocked on `input`
 * from you (a permission prompt, a question, a failed turn). */
export type AttentionReason = "done" | "input";

/** Says how a window is presented: which facts to read for it, and what those facts mean. Pure —
 * plain window data in, plain data out — so it runs wherever the windows are listed, with no
 * workspace and no services in sight. */
export type TerminalPresenter = {
  /** Nothing to say about this window is `undefined` — it simply falls through. */
  present(window: RawWindow): WindowPresentation | undefined;
};

/** Where a window runs: a worker by id, the backend there, and the container profile's name. */
export type WindowRunner = {
  /** What the machine is called, when it is not the server's own. */
  readonly machine?: string;
  readonly worker: string;
  readonly backend: "host" | "container";
  readonly container?: string;
};

/** One window of a change, as the navigation shows it: presented, not raw — the server says what
 * it is called and which icon it draws, and the page renders that. */
export type TerminalWindow = {
  index: number;
  /** The window id (`w-…`): stable across reordering, unlike the index. Opaque and independent of
   * the panes it holds. */
  id: string;
  /** What the navigation calls it. */
  label: string;
  /** The name you gave it, when you gave one: the user's own name, without the pane count `label`
   * may carry, and what a rename field starts from rather than the composed `label`. */
  title?: string;
  /** The long form: what is running, and where. A tooltip or status bar reads this. */
  detail: string;
  /** Which glyph to draw; a name the page knows, unknown names fall back to the terminal. */
  icon?: string;
  /** The icon's colour: "ok" when it is working, "idle" at a prompt. */
  state?: "ok" | "idle";
  /** Whether this window wants the user now; the server reports the edges, the page decides
   * what to do with them. */
  attention: boolean;
  /** Why it wants the user, when the agent said: `done`, or blocked on your `input`. */
  attentionReason?: AttentionReason;
  /** The presenter's own words to carry beside the name, e.g. what the agent just answered. */
  note?: string;
  /** Whether something still runs in any of its panes: a command, a script run, an editor, an
   * agent in a turn. Closing it would end that, so the page asks first. */
  busy?: boolean;
  active: boolean;
  /** Output arrived since you last looked at it. */
  activity: boolean;
  /** The window's pane session ids, in order: each is a host session the page can attach to. */
  readonly panes: readonly string[];
  /** The focused pane's session id. The page renders this pane until 5b composes the rest. */
  readonly activePane: string;
  /** The full directory the pane's shell is in now. */
  cwd?: string;
  /** Where that directory is, as the page shows it: change-relative inside the change, absolute
   * outside it. The page does not know the change's root, so the server is what says this. */
  where?: string;
  /** The harness this tab's Pi environment belongs to, shown beside the name. */
  harness?: string;
  /** Where the window runs, when that is not this machine itself: its worker, the backend there
   * and, in a container, the profile. Absent for the local worker's host. */
  readonly runner?: WindowRunner;
  /** Its worker cannot be reached now: what the window holds is unknown, not gone. */
  readonly unreachable?: boolean;
  /** The agent sessions open in its panes, as far as their reporters said. */
  readonly agentSessions?: readonly OpenAgentSession[];
};
