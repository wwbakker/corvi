/** Per-harness knowledge: how to start a subagent's session and which id to pin it to.
 *
 * Small and pure, so the one place that differs per harness is data. `pi` pins the session with
 * `--session-id` (exact project session id, created if missing) and takes `--model` /
 * `--thinking`; `opencode` takes a `ses_…` id, and its session is made first, with the model,
 * through its API, then opened with `--session` (as a prompted window's is, `opencodeWindowLaunch`);
 * `effort` is ignored there. `antigravity` (agy) cannot be given an id — `--conversation` only
 * resumes one that exists — so it runs `--continue`: the latest conversation of the working
 * directory, a new one the first time. `claude` takes a UUID (`sessionId`), and has no flag that
 * resumes a session or makes it when it is missing: `--resume` refuses one not yet made,
 * `--session-id` one already in use, and `--continue` exits when the directory has none. So it
 * runs `--resume`, and `--session-id` only when that fails: a first start makes the session, a
 * reopen resumes it, and a reopen after a crash cannot fork a second one. The window's working
 * directory is the subagent's directory, which is what keys a harness's own session storage. */
import type { Harness } from "@corvi/contracts/harness-profiles";

/** The effort levels `claude --effort` accepts. Corvi's own vocabulary also has `off` and
 * `minimal`, which Claude Code ignores with a warning of its own, so they are reported on the
 * profile and the flag is left out. */
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export const isClaudeEffort = (effort: string): boolean =>
  (CLAUDE_EFFORTS as readonly string[]).includes(effort);

/** The effort levels `agy --effort` accepts. Like Claude's, Corvi's `off` and `minimal` are reported
 * on the profile and the flag is left out. */
export const ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export const isAntigravityEffort = (effort: string): boolean =>
  (ANTIGRAVITY_EFFORTS as readonly string[]).includes(effort);

/** What an `agy` Corvi starts runs with, besides the profile's model and effort.
 *
 * `--settings` holds settings for this session only, never saved. It trusts exactly the pane's
 * directory: agy asks "Do you trust the contents of this project?" for every directory not in
 * `trustedWorkspaces`, the list matches exact paths (a trusted parent does not cover a change's
 * directories), and every change is a new directory. (claude has no such flag; its trust is written
 * into its configuration instead, `./claudeTrust`.) `--settings` cannot carry hooks or MCP
 * servers (agy refuses unknown keys), which is why Corvi's reporter and tools come from the plugin
 * `bun run extension:install:antigravity` links into `~/.gemini/config/plugins/corvi`. */
export const antigravityArgs = (input: {
  readonly cwd: string;
  readonly model?: string;
  readonly effort?: string;
}): readonly string[] => [
  "--settings",
  JSON.stringify({ trustedWorkspaces: [input.cwd] }),
  ...(input.model === undefined ? [] : ["--model", input.model]),
  // A level agy does not accept is a warning on the profile, and is not passed.
  ...(input.effort === undefined || !isAntigravityEffort(input.effort) ? [] : ["--effort", input.effort]),
];

/** What every opencode Corvi starts runs with: its own private server. opencode (2.x) otherwise
 * attaches to the user's shared background service, which was started elsewhere and so has none
 * of the pane's environment — no `OPENCODE_CONFIG_CONTENT` (Corvi's MCP server) and no `CORVI_*`
 * variables (the reporter and the relay) — or, with the pane's own state directory, fails to
 * start a second service on the same port. */
export const OPENCODE_PANE_FLAGS: readonly string[] = ["--standalone"];

export type HarnessLaunch = {
  readonly command: string;
  readonly args: readonly string[];
};

export type HarnessInput = {
  readonly harness: Harness;
  /** The id the session is pinned to: a UUID for claude and `ses_…` for opencode, which accept
   * nothing else. */
  readonly sessionId: string;
  readonly label: string;
  /** The window's working directory: the subagent's own directory. */
  readonly cwd: string;
  readonly model?: string;
  readonly effort?: string;
  /** The message to start on, for a harness that takes it on its command line (agy's `-i`,
   * claude's prompt argument): a
   * message typed into a program that has only just started can be lost before it reads input, so
   * the first one goes in at launch and only later ones are typed. Ignored by the others, whose
   * relays ask for their messages. */
  readonly prompt?: string;
};

/** A message as text only: line ends as newlines, and no control character but a newline or a tab. */
const pastable = (text: string): string =>
  text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");

/** The shell script a claude subagent runs, given the session id and then claude's other
 * arguments: resume the session, or make it when there is none to resume. A resumed session that
 * later exits with a failure makes nothing: its id is in use, and `--session-id` refuses it. */
const CLAUDE_RESUME_OR_START =
  'id=$1; shift; claude --resume "$id" "$@" || exec claude --session-id "$id" "$@"';

/** The shell script that makes an opencode session and then opens it, given the session id and
 * the session as JSON, and then either the first prompt (`plugin`) or opencode's other arguments.
 * Making one that exists answers it unchanged, so a reopen resumes it. A subagent's session is made
 * first because the interactive opencode, given an id that does not exist yet, stays on its home
 * screen while the relay's turns run unseen; a window's, to pin its model (`opencodeWindowLaunch`).
 * Corvi's plugin (`integrations/opencode`) reads the session from `CORVI_OPENCODE_SESSION_ID`: a
 * subagent's relay prompts it, and a window's first prompt (`CORVI_OPENCODE_FIRST_PROMPT`) goes to
 * it. */
const opencodeCreateAndOpen = (opens: "subagent" | "plugin" | "opencode"): string =>
  [
    // opencode says what was wrong on stdout: shown only then.
    `made=$(opencode api ${OPENCODE_PANE_FLAGS.join(" ")} session.create --data "$2") || { code=$?; printf '%s\\n' "$made" >&2; exit "$code"; }`,
    opens === "plugin" ? "id=$1; first=$3" : "id=$1; shift 2",
    [
      opens === "opencode" ? "" : "CORVI_OPENCODE_SESSION_ID=$id ",
      opens === "plugin" ? "CORVI_OPENCODE_FIRST_PROMPT=$first " : "",
      `exec opencode ${OPENCODE_PANE_FLAGS.join(" ")} --session "$id"`,
      opens === "plugin" ? "" : ' "$@"',
    ].join(""),
  ].join("; ");

/** A model as opencode's API takes it, from how a profile names it: `provider/model`, optionally
 * with `#variant`. A name without a provider names no opencode model: opencode's default is used. */
const opencodeModel = (
  model: string | undefined,
): {
  readonly model?: { readonly providerID: string; readonly id: string; readonly variant?: string };
} => {
  const [, providerID, id, variant] = /^([^/]+)\/([^#]+)(?:#(.+))?$/.exec(model ?? "") ?? [];
  return providerID === undefined || id === undefined
    ? {}
    : { model: { providerID, id, ...(variant === undefined ? {} : { variant }) } };
};

/** How a new opencode window that starts on `prompt` opens: in a session made first, with `model`
 * when it names one (`provider/model`), and opened by id.
 *
 * Not opencode's own `--prompt` on its home screen: opencode (2.4.5) submits that once its model
 * catalog has loaded, without waiting for the config layers, and so may run it on the catalog's first
 * model, its own hosted one. Its submit is also tried once only, and a prompt it turns away (a
 * dialog open, a model not loaded yet) stays in the input unsent. So `submittedBy: "plugin"` hands
 * the prompt to Corvi's opencode plugin, which submits it through opencode's server; `"opencode"`,
 * for an opencode without the plugin, still passes `--prompt`, on the session's pinned model. */
export const opencodeWindowLaunch = (input: {
  readonly sessionId: string;
  readonly cwd: string;
  readonly model?: string;
  readonly prompt: string;
  readonly submittedBy: "plugin" | "opencode";
}): HarnessLaunch => {
  const prompt = pastable(input.prompt);
  return {
    command: "sh",
    args: [
      "-c",
      opencodeCreateAndOpen(input.submittedBy),
      "opencode",
      input.sessionId,
      JSON.stringify({
        id: input.sessionId,
        ...opencodeModel(input.model),
        location: { directory: input.cwd },
      }),
      ...(input.submittedBy === "plugin" ? [prompt] : ["--prompt", prompt]),
    ],
  };
};

/** The command and arguments that start (or resume) a subagent session. */
export const launchOf = (input: HarnessInput): HarnessLaunch => {
  switch (input.harness) {
    case "pi":
      return {
        command: "pi",
        args: [
          "--session-id",
          input.sessionId,
          "--name",
          input.label,
          ...(input.model === undefined ? [] : ["--model", input.model]),
          ...(input.effort === undefined ? [] : ["--thinking", input.effort]),
        ],
      };
    case "claude":
      return {
        command: "sh",
        args: [
          "-c",
          CLAUDE_RESUME_OR_START,
          "claude",
          input.sessionId,
          ...(input.model === undefined ? [] : ["--model", input.model]),
          // A level claude does not accept is a warning on the profile, and is not passed.
          ...(input.effort === undefined || !isClaudeEffort(input.effort) ? [] : ["--effort", input.effort]),
          // The message to start on, as the interactive session's first prompt. `--` so a message
          // that begins with `-` is not read as a flag.
          ...(input.prompt === undefined ? [] : ["--", pastable(input.prompt)]),
        ],
      };
    case "antigravity":
      return {
        command: "agy",
        args: [
          ...antigravityArgs({
            cwd: input.cwd,
            ...(input.model === undefined ? {} : { model: input.model }),
            ...(input.effort === undefined ? {} : { effort: input.effort }),
          }),
          // The subagent's directory holds its conversation and nothing else's: the latest one there
          // is its own, and the first start begins it.
          "--continue",
          // Run the message first, then stay interactive in the same conversation.
          ...(input.prompt === undefined ? [] : ["-i", pastable(input.prompt)]),
        ],
      };
    case "opencode":
      return {
        command: "sh",
        args: [
          "-c",
          opencodeCreateAndOpen("subagent"),
          "opencode",
          input.sessionId,
          // opencode has no thinking level apart from a model's variant; `effort` is not passed.
          JSON.stringify({
            id: input.sessionId,
            title: input.label,
            ...opencodeModel(input.model),
            location: { directory: input.cwd },
          }),
        ],
      };
    default: {
      // Every harness has its own launch: a new one fails to compile here, rather than running as
      // another program.
      const unknown: never = input.harness;
      throw new Error(`no subagent launch for harness ${String(unknown)}`);
    }
  }
};

/** The program a harness's launch needs on the pane's PATH: the one its `launchOf` command runs,
 * or, for claude and opencode, the one its shell script runs. */
export const harnessProgram = (harness: Harness): string => {
  switch (harness) {
    case "pi":
      return "pi";
    case "claude":
      return "claude";
    case "antigravity":
      return "agy";
    case "opencode":
      return "opencode";
    default: {
      const unknown: never = harness;
      throw new Error(`no program for harness ${String(unknown)}`);
    }
  }
};

/** Whether a subagent's turns are typed into its pane by the server rather than submitted by a
 * relay inside the harness: claude and agy have no in-process API that could submit one, only
 * hooks. Their `Stop` hook relays the settled turn back (`corvi subagent turn`), as pi's and
 * opencode's relays do. */
export const turnsTypedIntoPane = (harness: Harness): boolean =>
  harness === "claude" || harness === "antigravity";

/** What typing an inbound message into a subagent's pane writes, for a harness whose relay is the
 * pane itself (claude and agy, which have no way to submit a turn from inside). Two writes, so the
 * program has read the paste before the return arrives:
 *
 * - `paste`: Ctrl+U to clear whatever is in the input line (a half-typed draft is lost, by
 *   decision), then the message as one bracketed paste, so its newlines, `/` and `@` stay text;
 * - `submit`: the return that sends it.
 *
 * The text is made safe to paste: no escape or other control character survives but a newline or
 * a tab, so nothing in a message can end the paste early or drive the terminal. */
export const typedTurn = (text: string): { readonly paste: string; readonly submit: string } => ({
  paste: `\u0015\u001b[200~${pastable(text)}\u001b[201~`,
  submit: "\r",
});
