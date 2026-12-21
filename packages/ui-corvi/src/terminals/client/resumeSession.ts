/** What the new-terminal dialog decides about a session to resume. Pure, so it is tested without a page.
 *
 * Which harness profile resumes it: a session belongs to one program, so only a profile of that
 * program can; the dialog keeps the user's choice when it fits and otherwise picks one for them.
 * And whether it is already open in a window, which the dialog then switches to instead. */
import type { TerminalWindow } from "../../domain/terminal.ts";

/** A harness profile as the dialog offers it: its key, the program it runs, and why it cannot be
 * chosen, if it cannot. */
export type OfferedHarnessProfile = {
  readonly key: string;
  readonly harness?: string;
  readonly problem?: string;
};

/** The dialog's harness selector value that resumes a session of `harness`: the current selection
 * when its program is that harness (`""` is the change default), else the change default when it
 * runs it, else that harness's own profile (the workspace's copy, or the built-in), else the first usable profile that runs it.
 * Undefined when no offered profile can. */
export const profileForSession = (input: {
  readonly harness: string;
  readonly selected: string;
  readonly userDefault: string;
  readonly profiles: readonly OfferedHarnessProfile[];
}): string | undefined => {
  const runs = (key: string): boolean =>
    input.profiles.some(
      (profile) => profile.key === key && profile.harness === input.harness && profile.problem === undefined,
    );
  const selected = input.selected === "" ? input.userDefault : input.selected;
  if (runs(selected)) return input.selected;
  if (runs(input.userDefault)) return "";
  const own = [`workspace:${input.harness}`, `builtin:${input.harness}`].find(runs);
  if (own !== undefined) return own;
  return input.profiles.find((profile) => profile.harness === input.harness && profile.problem === undefined)
    ?.key;
};

/** A session's line in the dialog: its title, or what stands in for one. */
export const sessionTitle = (session: { readonly title?: string }): string =>
  session.title?.trim() || "Untitled session";

/** Where a session is open: the window, and the pane of it. */
export type OpenSession = { readonly window: TerminalWindow; readonly pane: string };

/** The window of `windows` that has the session open, or undefined when none is known to. */
export const openSessionIn = (
  session: { readonly harness: string; readonly sessionId: string },
  windows: readonly TerminalWindow[],
): OpenSession | undefined => {
  for (const window of windows) {
    const open = window.agentSessions?.find(
      (one) => one.harness === session.harness && one.sessionId === session.sessionId,
    );
    if (open !== undefined) return { window, pane: open.pane };
  }
  return undefined;
};

/** How a session's line says it is open. An agent's window is usually named after its session, and
 * then the name would only repeat the line above it. */
export const openMark = (session: { readonly title?: string }, open: OpenSession): string =>
  open.window.label === sessionTitle(session) ? "open in a window" : `open in ${open.window.label}`;
