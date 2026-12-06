import { expect, test } from "bun:test";

import { trackSession } from "../src/inbox.ts";

/** Which opencode session an inbox notice goes to: the one the user's last prompt went into,
 * never a subagent's child session. (The loop itself is tested in `integrations/pi/test`.) */

type Seen = Parameters<ReturnType<typeof trackSession>["see"]>[0];

const session = (type: "session.created" | "session.deleted", id: string, parentID?: string): Seen =>
  ({
    type,
    properties: { info: { id, ...(parentID === undefined ? {} : { parentID }) } },
  }) as unknown as Seen;

const message = (sessionID: string, role: "user" | "assistant", summary = false): Seen =>
  ({
    type: "message.updated",
    properties: { info: { id: `m-${sessionID}`, sessionID, role, ...(summary ? { summary: true } : {}) } },
  }) as unknown as Seen;

test("the pane's session is the one of the user's last prompt", () => {
  const tracked = trackSession();
  expect(tracked.current()).toBeUndefined();
  tracked.see(session("session.created", "root"));
  // A session nobody prompted yet is not one to prompt into.
  expect(tracked.current()).toBeUndefined();
  tracked.see(message("root", "user"));
  expect(tracked.current()).toBe("root");
  // An answer, a generated summary and a subagent's own prompt change nothing.
  tracked.see(message("other", "assistant"));
  tracked.see(message("other", "user", true));
  tracked.see(session("session.created", "child", "root"));
  tracked.see(message("child", "user"));
  expect(tracked.current()).toBe("root");
  // The user moves to another session of their own, and the notice follows.
  tracked.see(session("session.created", "second"));
  tracked.see(message("second", "user"));
  expect(tracked.current()).toBe("second");
  tracked.see(session("session.deleted", "second"));
  expect(tracked.current()).toBeUndefined();
});
