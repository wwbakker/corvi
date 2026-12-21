/**
 * The last screens of ended sessions, as text.
 *
 * A session's screen is dropped when it ends (unless its window is kept open), but what it last
 * showed is often why it ended. The text is kept in memory for as many sessions as the host retains
 * ended ones; a server restart forgets it. Filled by `./session.ts`, which owns the screens.
 */
import { SCREEN_MAX_LINES } from "@corvi/contracts/terminal";
import type { Screen, ScreenText } from "./screen.ts";

/** As many as the host retains ended sessions (`MAX_DEAD_SESSIONS` in `@corvi/workers`' `host.ts`). */
const MAX_ENDED_SCREENS = 64;

/** By hub key, oldest end first. A promise: the screen's parser may still be applying the last
 * bytes when the session ends. */
const ended = new Map<string, Promise<ScreenText>>();

/** Take over a screen whose session ended: keep its text once it has applied every byte up to
 * `received`, then dispose it. */
export const keepEndedScreen = (key: string, screen: Screen, received: number): void => {
  const text = screen
    .whenApplied(received)
    .then(() => screen.text(SCREEN_MAX_LINES))
    .finally(() => screen.dispose());
  // Nobody may ever read it; a failure is the reader's to hear, not an unhandled rejection.
  text.catch(() => undefined);
  ended.delete(key);
  ended.set(key, text);
  for (const oldest of ended.keys()) {
    if (ended.size <= MAX_ENDED_SCREENS) break;
    ended.delete(oldest);
  }
};

/** What an ended session last showed, with up to `scrollback` rows above it; undefined when its
 * text is not kept (any more). */
export const endedScreenText = async (key: string, scrollback: number): Promise<ScreenText | undefined> => {
  const text = await ended.get(key);
  if (text === undefined) return undefined;
  const from = Math.max(0, text.scrollback.length - scrollback);
  return { ...text, scrollback: text.scrollback.slice(from) };
};

/** Forget every ended screen, for `closeAttachments`. */
export const clearEndedScreens = (): void => ended.clear();
