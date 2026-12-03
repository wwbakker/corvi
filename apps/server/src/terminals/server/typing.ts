/**
 * Typing a turn into a pane. A subagent whose harness has no way to submit a turn from inside
 * (agy) gets its inbound messages typed into its pane by the server, which owns the pty — the same
 * kind of write an action's prompt delivery makes (`action-sessions.ts`).
 *
 * Two writes with a pause between them, so the program has read a whole paste before the return
 * that submits it arrives. What the bytes are is the harness's knowledge (`typedTurn` in
 * `@corvi/agents/harness`); this module only delivers them.
 */
import { Effect } from "effect";

import type { CommandFailure } from "@corvi/terminals/model";
import { writeToHostWindow } from "./windows.ts";
import { asFailure } from "./window-reads.ts";

/** How long the return waits after the paste. */
const SUBMIT_AFTER_MS = 150;

const write = async (sessionId: string, data: string): Promise<void> => {
  // A dead or unknown session is a failed delivery, never a silent one.
  if (!(await writeToHostWindow(sessionId, data))) throw new Error(`no live terminal for ${sessionId}`);
};

/** Type a turn into a live session: the paste, then the return. */
export const typeIntoSession = (
  sessionId: string,
  turn: { readonly paste: string; readonly submit: string },
): Effect.Effect<void, CommandFailure> =>
  Effect.tryPromise({
    try: async () => {
      await write(sessionId, turn.paste);
      await new Promise((resolve) => setTimeout(resolve, SUBMIT_AFTER_MS));
      await write(sessionId, turn.submit);
    },
    catch: asFailure,
  });
