import type { TerminalWindow } from "@corvi/contracts/terminal";
import type { RawWindow, WindowPresentation } from "../../integrations/types.ts";
import { agentsWindowPresenter } from "@corvi/agents/presenter";
import { commandWindowPresenter } from "@corvi/terminals/presenter";

/**
 * The presentation half of the terminal: raw window facts (host-session facts shaped in
 * `windows.ts`) in, the shape the page draws out.
 *
 * Everything here is pure, and the window presenter is the agents package's own, imported
 * directly rather than read through a registry: the pipeline that lists windows stays a leaf. Presenters are global — they run no effects and take no capabilities, and a
 * window's name cannot depend on whose client is looking at it. The core's defaults answer
 * where the presenter leaves a field alone.
 */

/** Shells: a window sitting at a prompt is idle, whatever the shell is called. */
const SHELLS = ["zsh", "bash", "sh", "fish", "-zsh", "-bash"];

/** One window as the page sees it, plus the accounting the overview and the power control read:
 * `busy` (is anything running), which the page also reads to ask before Close, and the
 * server-only agent pair `agent`/`working`, which the wire ignores. */
export type PresentedWindow = TerminalWindow & {
  busy: boolean;
  working: boolean;
  agent: boolean;
  /** A window with an agent, in any of its panes, that this server has heard nothing from: no status
   * reported (or cleared) since it started, and none parsed from the agent's output. Statuses live in
   * server memory, so after a restart a working agent reads as idle until its next heartbeat; the
   * orchestrator's slots and the power rule count a silent window as working for that long
   * (`./restart-grace.ts`). Set where windows are listed, which is where the stored status is known;
   * absent means heard. */
  silent?: boolean;
  /** The pane of the project's standing agent, when the window has it
   * (`projects/server/standing-agent.ts`). Set where windows are listed, like `silent`. */
  standing?: string;
};

/** What the merge has gathered from the presenters before the core's defaults compose it:
 * fields the presenters left undefined fall through to later presenters, then to here. */
const merged = (raw: RawWindow): WindowPresentation =>
  [agentsWindowPresenter, commandWindowPresenter].reduce<WindowPresentation>((acc, presenter) => {
    const answer = presenter.present(raw);
    if (!answer) return acc; // a presenter with nothing to say contributes nothing
    return {
      label: acc.label ?? answer.label,
      running: acc.running ?? answer.running,
      detail: acc.detail ?? answer.detail,
      icon: acc.icon ?? answer.icon,
      state: acc.state ?? answer.state,
      busy: acc.busy ?? answer.busy,
      working: acc.working ?? answer.working,
      agent: acc.agent ?? answer.agent,
      attention: acc.attention ?? answer.attention,
      attentionReason: acc.attentionReason ?? answer.attentionReason,
      note: acc.note ?? answer.note,
    };
  }, {});

/**
 * Present one raw window: ask the presenters what it is, and compose the core's defaults
 * around whatever they answered.
 *
 * The first presenter that answers a field wins (registration order within an extension, load
 * order across them); what nobody answered, the core says:
 *
 * - the base name is where the window is now (`place`, the directory its shell announced), then
 *   the terminal's own title, then the directory it was opened in, or the label a script gave
 *   it; a prompt that announces its cwd is what keeps a window named while a command takes the
 *   title over;
 * - a name you gave replaces all of that and is not extended with what is running; a split
 *   window's pane count still follows it;
 * - the composed name appends what is running in the foreground, without repeating a name that
 *   already says it — `corvi (gradle)`, `corvi (zsh)` at a prompt;
 * - busy is "not a shell" — the heuristic the overview's terminals fact uses, with an agent
 *   believed over its process name (an agent at its prompt is `node`).
 *
 * Pure, and exported for the tests: the page renders exactly what this says.
 */
export const presentWindow = (raw: RawWindow): PresentedWindow => {
  const said = merged(raw);
  // Where the window is beats what the terminal calls itself: a prompt may rewrite its title to
  // the command it is running, and the place is the part worth keeping then. Both are bases, not
  // labels, so what a presenter adds still attaches to them.
  const base = raw.place ?? raw.terminalTitle ?? (raw.named ? raw.name : raw.directory || raw.name);
  const what = said.running ?? raw.command;
  const composed = raw.title ?? said.label ?? (what && what !== base ? `${base} (${what})` : base);
  return {
    index: raw.index,
    id: raw.id,
    // A name you gave replaces the presenters' label and the composed default; the pane count is
    // a structural fact about the window, so it stays on either. `detail` still says what runs and
    // where, and the presenters still answer the icon, state and note.
    label: raw.panes.length > 1 ? `${composed} (${raw.panes.length} panes)` : composed,
    ...(raw.title !== undefined ? { title: raw.title } : {}),
    detail: `${said.detail ?? `${raw.name} (${raw.command}) in ${raw.place ?? raw.directory}`}${
      raw.harness === undefined ? "" : ` · harness ${raw.harness}`
    }`,
    icon: said.icon ?? "terminal",
    state: said.state ?? "idle",
    active: raw.active,
    activity: raw.activity,
    attention: raw.subagent === true ? false : (said.attention ?? false),
    // The reason rides with the attention it explains: none for a subagent, none without it.
    ...(raw.subagent !== true && said.attention === true && said.attentionReason !== undefined
      ? { attentionReason: said.attentionReason }
      : {}),
    note: said.note,
    busy: said.busy ?? (Boolean(raw.command) && !SHELLS.includes(raw.command)),
    // A subagent's host window is not the agent: its own view carries the activity, so the
    // window never blocks, exactly as it never wants the user.
    agent: raw.subagent === true ? false : (said.agent ?? false),
    working: raw.subagent === true ? false : (said.working ?? false),
    panes: raw.panes,
    activePane: raw.activePane,
    ...(raw.harness === undefined ? {} : { harness: raw.harness }),
    ...(raw.cwd === undefined ? {} : { cwd: raw.cwd }),
    // Where the window is, as the page shows it: the raw facts carry the change-relative form
    // (windows.ts), because the page does not know the change's root.
    ...(raw.where === undefined ? {} : { where: raw.where }),
    ...(raw.agentSessions === undefined ? {} : { agentSessions: raw.agentSessions }),
  };
};
