/**
 * What a pane shows, as text, for a caller that is not a page: an agent checking on a subagent, or
 * on a command it started.
 *
 * This module says which session is meant (a window, a pane or a subagent; the live one, else the
 * one that ended last) and leaves the reading to the session bridge (`readScreen`). It only looks:
 * nothing is started, selected or resized.
 */
import { Effect } from "effect";

import type { TerminalScreenDto } from "@corvi/contracts/api";
import { BadRequestError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import { SCREEN_MAX_LINES } from "@corvi/contracts/terminal";
import { hostClient, hostRunning, type SessionInfo } from "@corvi/terminals/node/host-connection";
import { readScreen, terminalUnavailable } from "@corvi/terminals/node/session";

import { messageOf } from "../../capabilities/effect/support.ts";
import { describeOwner, ownerKey, sessionOwnerKey, type TerminalOwner } from "./owner.ts";
import { isClosedSession } from "./window-env.ts";
import { isKeptOpen, listWindowsAsync } from "./window-reads.ts";

/** Which of an owner's panes to read: a window's focused one, exactly the one named, a subagent's, or
 * the active window's. A window and a pane are named apart because a window's id is also its first
 * pane's. */
export type ScreenTarget =
  { readonly window: string } | { readonly pane: string } | { readonly subagent: string } | "active";

/** The `?lines=` of a screen read: how many rows above the screen to include. A plain whole number,
 * 0 when it is not given. */
export const screenLinesOf = (url: string): Effect.Effect<number, BadRequestError> => {
  const raw = new URL(url).searchParams.get("lines") ?? "0";
  const lines = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return lines <= SCREEN_MAX_LINES
    ? Effect.succeed(lines)
    : Effect.fail(
        new BadRequestError({ message: `lines must be a whole number from 0 to ${SCREEN_MAX_LINES}` }),
      );
};

const windowOf = (session: SessionInfo): string => session.metadata?.window ?? session.id;

/** The newest of one window's, pane's or subagent's sessions that no window shows any more: one that
 * was closed and whose process is still ending, else the one that ended last. */
const lastGone = (sessions: readonly SessionInfo[]): SessionInfo | undefined =>
  sessions.find((session) => session.alive) ??
  sessions.toSorted((left, right) => (right.exitedAt ?? "").localeCompare(left.exitedAt ?? ""))[0];

/** The owner's own sessions: another owner's is never found. A host that is not running has none;
 * it is not started just to be asked. */
const sessionsOf = async (owner: TerminalOwner): Promise<readonly SessionInfo[]> => {
  if (!hostRunning()) return [];
  const key = ownerKey(owner);
  return (await (await hostClient()).list()).filter((session) => sessionOwnerKey(session) === key);
};

/** The session a target means. */
const sessionOf = async (owner: TerminalOwner, target: ScreenTarget): Promise<SessionInfo | undefined> => {
  if (typeof target === "object" && "subagent" in target) {
    const its = (await sessionsOf(owner)).filter(
      (session) => session.metadata?.subagentId?.trim() === target.subagent,
    );
    return its.find((session) => session.alive && !isClosedSession(session.id)) ?? lastGone(its);
  }
  // The windows first: a session they name is then in the later list, even one just opened.
  const windows = await listWindowsAsync(owner);
  const own = await sessionsOf(owner);
  const pane =
    target === "active"
      ? (windows.find((window) => window.active) ?? windows[0])?.activePane
      : "pane" in target
        ? target.pane
        : windows.find((window) => window.id === target.window)?.activePane;
  if (pane !== undefined) return own.find((session) => session.id === pane);
  return typeof target === "object" && "window" in target
    ? lastGone(own.filter((session) => windowOf(session) === target.window))
    : undefined;
};

const missing = (owner: TerminalOwner, target: ScreenTarget): string =>
  target === "active"
    ? `no terminal window in ${describeOwner(owner)}`
    : "subagent" in target
      ? `subagent ${target.subagent} has no window, and the terminal host knows of none that ended`
      : "pane" in target
        ? `no pane ${target.pane} in ${describeOwner(owner)}`
        : `no window ${target.window} in ${describeOwner(owner)}`;

const readAsync = async (
  owner: TerminalOwner,
  target: ScreenTarget,
  lines: number,
): Promise<TerminalScreenDto | NotFoundError> => {
  const unavailable = terminalUnavailable();
  if (unavailable !== undefined) throw new Error(unavailable);
  const key = ownerKey(owner);
  const session = await sessionOf(owner, target);
  if (session === undefined) return new NotFoundError({ message: missing(owner, target) });
  const text = await readScreen(session, lines, (end) => isKeptOpen(key, session.id, end));
  if (text === undefined) {
    return new NotFoundError({
      message: `window ${windowOf(session)} has ended${
        session.exitedAt === undefined ? "" : ` (at ${session.exitedAt})`
      } and what it showed is no longer kept`,
    });
  }
  return {
    pane: session.id,
    window: windowOf(session),
    ...text,
    ...(session.alive
      ? {}
      : {
          ended: {
            ...(session.exitedAt === undefined ? {} : { at: session.exitedAt }),
            ...(session.exitCode === undefined ? {} : { exitCode: session.exitCode }),
            ...(session.signal === undefined ? {} : { signal: session.signal }),
          },
        }),
  };
};

/** What one of the owner's panes shows, with up to `lines` rows above the screen. */
export const paneScreen = (
  owner: TerminalOwner,
  target: ScreenTarget,
  lines: number,
): Effect.Effect<TerminalScreenDto, NotFoundError | InternalError> =>
  Effect.tryPromise({
    try: () => readAsync(owner, target, lines),
    catch: (cause) => new InternalError({ message: `could not read the screen: ${messageOf(cause)}` }),
  }).pipe(
    Effect.flatMap((answer) =>
      answer instanceof NotFoundError ? Effect.fail(answer) : Effect.succeed(answer),
    ),
  );
