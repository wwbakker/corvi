/**
 * A page's terminal socket, for a window of a change: the window system's answers composed with
 * the session bridge in `@corvi/terminals/node/session`.
 *
 * The bridge knows host sessions, not windows. This module says which session a page means (the
 * pane it named, or the active window's active pane) and whether a window wants its screen kept
 * after its session ends.
 */
import { openSession as openHostSession, terminalUnavailable } from "@corvi/terminals/node/session";
import type { TerminalSession } from "@corvi/terminals/node/terminal-socket";
import { ownerKey, type TerminalOwner } from "./owner.ts";
import { activeHostPane } from "./windows.ts";
import { isKeptOpen } from "./window-reads.ts";

/** Hand back a session the socket drives, for a window the change already has. `paneSessionId`
 * names the pane the page wants to attach to; absent means the active window's active pane. A
 * named pane that is gone is refused, and a change with no window is refused too: neither may fall
 * through to, or start, a shell. */
export const openSession = async (
  owner: TerminalOwner,
  size: { readonly cols: number; readonly rows: number },
  paneSessionId?: string,
): Promise<TerminalSession> => {
  const unavailable = terminalUnavailable();
  if (unavailable !== undefined) throw new Error(unavailable);
  const pane = await activeHostPane(owner, paneSessionId);
  const key = ownerKey(owner);
  return openHostSession(pane.worker, pane.id, size, (end) => isKeptOpen(key, pane.id, end));
};
