/** How an opencode Corvi starts opens: with its own server, in a session made first when it must
 * be (a subagent's, a window's that starts on a prompt). Pure: the implementation
 * (`node/index.ts`) builds its commands from these. */
import { pastable, type HarnessLaunch } from "@corvi/agents/harnesses";

/** What every opencode Corvi starts runs with: its own private server. opencode (2.x) otherwise
 * attaches to the user's shared background service, which was started elsewhere and so has none
 * of the pane's environment — no `OPENCODE_CONFIG_CONTENT` (Corvi's MCP server) and no `CORVI_*`
 * variables (the reporter and the relay) — or, with the pane's own state directory, fails to
 * start a second service on the same port. */
export const OPENCODE_PANE_FLAGS: readonly string[] = ["--standalone"];

/** The shell script that makes an opencode session and then opens it, given the session id and
 * the session as JSON, and then either the first prompt (`plugin`) or opencode's other arguments.
 * Making one that exists answers it unchanged, so a reopen resumes it. A subagent's session is made
 * first because the interactive opencode, given an id that does not exist yet, stays on its home
 * screen while the relay's turns run unseen; a window's, to pin its model (`opencodeWindowLaunch`).
 * Corvi's plugin (`integrations/opencode`) reads the session from `CORVI_OPENCODE_SESSION_ID`: a
 * subagent's relay prompts it, and a window's first prompt (`CORVI_OPENCODE_FIRST_PROMPT`) goes to
 * it. */
export const opencodeCreateAndOpen = (opens: "subagent" | "plugin" | "opencode"): string =>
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
export const opencodeModel = (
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
