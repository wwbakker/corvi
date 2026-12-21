import { expect, test } from "bun:test";
import { budget, until } from "@corvi/test-support/wait";

import { trackSessions } from "../src/sessions.ts";
import {
  created,
  delivered,
  ended,
  permissionAsked,
  queued,
  said,
  shellExited,
  shellStarted,
  started,
} from "./events.ts";

const tracked = (): ReturnType<typeof trackSessions> & { readonly expired: () => number } => {
  let expired = 0;
  return { ...trackSessions({ onExpired: () => (expired += 1), wakeMs: 20 }), expired: () => expired };
};

test("the answer is the last message's texts, in their order", () => {
  const sessions = tracked();
  sessions.see(said("ses_1", "before the tool", "msg_1"));
  sessions.see(said("ses_1", "second", "msg_2", 1));
  sessions.see(said("ses_1", "first", "msg_2", 0));
  expect(sessions.get("ses_1")?.answer).toEqual(["first", "second"]);
});

test("the pane's session is the one of the user's last prompt, never a child's", () => {
  const sessions = tracked();
  sessions.see(created("root"));
  // A session nobody prompted yet is not one to prompt into.
  expect(sessions.current()).toBeUndefined();
  sessions.see(queued("root", "m1"));
  expect(sessions.current()?.id).toBe("root");
  sessions.see(created("child", "root"));
  sessions.see(queued("child", "m2"));
  sessions.see(created("other"));
  sessions.see(queued("other", "m3", "synthetic"));
  expect(sessions.current()?.id).toBe("root");
  sessions.see(queued("other", "m4"));
  expect(sessions.current()?.id).toBe("other");
  sessions.see({ type: "session.deleted", data: { sessionID: "other" } });
  expect(sessions.current()).toBeUndefined();
});

test("a session is busy while a subagent it started runs, and until that wakes it", async () => {
  const sessions = tracked();
  for (const event of [
    created("root"),
    started("root"),
    created("child", "root"),
    started("child"),
    ended("root"),
  ])
    sessions.see(event);
  expect(sessions.busy("root")).toBe(true);
  sessions.see(ended("child"));
  // The result is on its way: the turn has not ended between the two runs.
  expect(sessions.busy("root")).toBe(true);
  for (const event of [queued("root", "m", "synthetic"), started("root"), delivered("root", "m")])
    sessions.see(event);
  await Bun.sleep(40); // twice the wake-up's wait (`wakeMs`), which must not run out
  expect(sessions.expired()).toBe(0);
  sessions.see(ended("root"));
  expect(sessions.busy("root")).toBe(false);
});

test("a background shell keeps its session busy, and a wake-up that never comes does not", async () => {
  const sessions = tracked();
  for (const event of [created("root"), started("root"), shellStarted("root", "sh_1"), ended("root")])
    sessions.see(event);
  expect(sessions.busy("root")).toBe(true);
  sessions.see(shellExited("sh_1"));
  expect(sessions.busy("root")).toBe(true);
  await until(async () => sessions.expired(), 1, budget(5_000), 5);
  expect(sessions.busy("root")).toBe(false);
});

test("another session's run does not make this one busy", () => {
  const sessions = tracked();
  for (const event of [created("a"), created("b"), started("b")]) sessions.see(event);
  expect(sessions.busy("a")).toBe(false);
  expect(sessions.anyBusy()).toBe(true);
});

test("a prompt closes with the run that asked it", () => {
  const sessions = tracked();
  sessions.see(started("root"));
  sessions.see(permissionAsked("root", "per_1"));
  expect(sessions.openPrompt()?.sessionID).toBe("root");
  sessions.see({ type: "session.execution.interrupted", data: { sessionID: "root" } });
  expect(sessions.openPrompt()).toBeUndefined();
});

test("a failed run ends even when its error says nothing", () => {
  const sessions = tracked();
  sessions.see(started("root"));
  sessions.see({ type: "session.execution.failed", data: { sessionID: "root" } });
  expect(sessions.busy("root")).toBe(false);
  expect(sessions.get("root")?.outcome).toEqual({ type: "failed", error: "opencode gave no reason" });
});
