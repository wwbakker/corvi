/** What a pane receives when its turns are typed into it, said once for every harness. The
 * harnesses themselves, and what each does with a turn, are `@corvi/agents/harnesses`. */

/** A message as text only: line ends as newlines, and no control character but a newline or a tab. */
export const pastable = (text: string): string =>
  text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");

/** What typing an inbound message into a subagent's pane writes, for a harness whose turns are
 * typed into its pane (`turns: "typed-into-pane"`). Two writes, so the program has read the paste
 * before the return arrives:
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
