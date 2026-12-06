import type { AttentionReason, TerminalPresenter } from "@corvi/contracts/terminal";

/**
 * What a coding agent in a terminal window is doing, as it says itself.
 *
 * A window running pi, opencode, Claude Code or agy looks like any other `node` process, so nothing here can tell
 * "thinking" from "waiting for you to answer" — which is the one thing worth knowing about it.
 * The agent's reporter publishes its status through the Corvi CLI (`corvi status`), which the
 * server turns into the `@agent_*` window facts: pi's extension (`integrations/pi`), opencode's
 * plugin (`integrations/opencode`), Claude Code's plugin (`integrations/claude`), agy's plugin
 * (`integrations/antigravity`), or any other writer of the protocol.
 *
 * The facts are option-shaped because the presenter's input is, and the host path synthesizes
 * the same option names. The
 * agent's name is published beside the state as `@agent_name` and the session's name as
 * `@agent_session_name` (pi names the session from your first message, opencode titles it after
 * the first exchange); when the session name is there it is the label, because "example-api -
 * (opencode working)" says less about what is in the window than the name the session was given
 * does. The state stays in the icon's colour.
 *
 * The vocabulary is the reporter protocol stated in docs/manual/terminals.md: the core never
 * parses `@agent_status`, it only carries the window options presenters declare.
 */
const AGENT_STATES = ["working", "waiting"] as const;
type AgentState = (typeof AGENT_STATES)[number];

const agentOf = (option: string | undefined): AgentState | undefined =>
  AGENT_STATES.find((state) => state === option);

/** Why a waiting agent waits, from `@agent_waiting_reason`; anything else is no reason. */
const reasonOf = (option: string | undefined): AttentionReason | undefined =>
  option === "done" || option === "input" ? option : undefined;

/** What the window is doing, said the way a person would: "claude working", "claude needs you",
 * "claude done", or "claude waiting" when its reporter does not say why. */
const doing = (agent: AgentState, reason: AttentionReason | undefined): string =>
  agent === "working" ? "working" : reason === "input" ? "needs you" : reason === "done" ? "done" : "waiting";

/** The presenter: reads `@agent_status` from every window's facts and answers for windows where an
 * agent speaks, or for panes launched directly as an agent before their reporter speaks. Everything
 * it leaves undefined — the label, the detail — the core composes from the raw facts, exactly as it
 * does for a plain shell. */
export const agentsWindowPresenter: TerminalPresenter = {
  present: (window) => {
    const agent = agentOf(window.options["@agent_status"]);
    if (!agent) {
      // A pane launched directly as an agent harness (e.g. agy, which fires no hook until the
      // first turn) is still an idle agent window before its reporter speaks. Leave `label` and
      // `running` undefined so a harness window's own label (or a prompt-started window's process
      // name) names the tab, and keep `attention: false` so opening a window never triggers a
      // notification edge.
      const launched = window.agent?.trim();
      if (!launched) return undefined;
      return {
        label: undefined,
        running: undefined,
        icon: "agent",
        state: "idle",
        busy: false,
        agent: true,
        working: false,
        attention: false,
        note: undefined,
      };
    }
    // Who is speaking: "pi", "opencode", "claude", "antigravity". A reporter that predates `@agent_name` still reads.
    const who = window.options["@agent_name"]?.trim() || window.agent?.trim() || "agent";
    const name = window.options["@agent_session_name"]?.trim();
    const note = window.options["@agent_last_message"]?.trim();
    const reason = agent === "waiting" ? reasonOf(window.options["@agent_waiting_reason"]) : undefined;
    return {
      // The session's own name, when the agent has given it one; otherwise the core composes the
      // label from the repository, exactly as it does for a plain shell.
      label: name || undefined,
      // An agent is `node` as far as the process table is concerned, which says nothing; what it told us
      // about itself says everything.
      running: `${who} ${doing(agent, reason)}`,
      icon: "agent",
      state: agent === "working" ? "ok" : "idle",
      busy: agent === "working",
      // The explicit agent fact, and the agent-only account of work, separate from `busy`: the
      // quiet rule waits on these and only these, so a build or a test run never blocks.
      agent: true,
      working: agent === "working",
      // Waiting for you is what a notification is for; working is not. The edge into this is
      // the one thing the core looks at.
      attention: agent === "waiting",
      // Why: a finished turn and one blocked on you are different news, and the notification
      // and the tab say which.
      attentionReason: reason,
      // What it just answered, in its own words.
      note: note || undefined,
    };
  },
};
