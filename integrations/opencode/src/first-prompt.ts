/**
 * A window's first prompt: Corvi opens an opencode window that starts on a prompt in a session it
 * made (`@corvi/opencode-harness`'s `opencodeWindowLaunch`, `src/launch.ts`), names that session in
 * `CORVI_OPENCODE_SESSION_ID` and the prompt in `CORVI_OPENCODE_FIRST_PROMPT`, and the plugin submits
 * it through opencode's server. opencode's own `--prompt` is submitted by its interface, which tries
 * once and can leave the prompt unsent.
 */
import type { PluginContext } from "./host.ts";

export type FirstPrompt = { readonly sessionID: string; readonly text: string };

/** The first prompt this process was started with, taken out of `env` so that it is submitted once,
 * and so that nothing opencode starts afterwards inherits it. Undefined when there is none, or no
 * session to submit it to. */
export const takeFirstPrompt = (env: NodeJS.ProcessEnv = process.env): FirstPrompt | undefined => {
  const text = env.CORVI_OPENCODE_FIRST_PROMPT ?? "";
  delete env.CORVI_OPENCODE_FIRST_PROMPT;
  const sessionID = env.CORVI_OPENCODE_SESSION_ID?.trim() ?? "";
  return text.trim() === "" || sessionID === "" ? undefined : { sessionID, text };
};

/** Submit `first`; a failure goes to the log. */
export const submitFirstPrompt = async (
  context: Pick<PluginContext, "session">,
  first: FirstPrompt,
  log: (message: string) => void,
): Promise<void> => {
  try {
    await context.session.prompt(first);
  } catch (error) {
    log(
      `the window's first prompt was not submitted: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};
