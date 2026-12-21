import { expect, test } from "bun:test";
import type { TerminalWindow } from "../src/domain/terminal.ts";
import {
  openMark,
  openSessionIn,
  profileForSession,
  sessionTitle,
} from "../src/terminals/client/resumeSession.ts";

const profiles = [
  { key: "builtin:pi", harness: "pi" },
  { key: "builtin:claude", harness: "claude" },
  { key: "workspace:opus", harness: "claude" },
  { key: "workspace:broken", harness: "opencode", problem: "no base" },
  { key: "workspace:oc", harness: "opencode" },
] as const;

test("a session is resumed with the user's choice when it runs the session's harness", () => {
  expect(
    profileForSession({ harness: "claude", selected: "workspace:opus", userDefault: "builtin:pi", profiles }),
  ).toBe("workspace:opus");
  // "" is the change default, kept when the default runs the harness.
  expect(profileForSession({ harness: "pi", selected: "", userDefault: "builtin:pi", profiles })).toBe("");
});

test("otherwise the change default, then the harness's built-in, then any usable profile of it", () => {
  expect(
    profileForSession({ harness: "claude", selected: "builtin:pi", userDefault: "workspace:opus", profiles }),
  ).toBe("");
  expect(
    profileForSession({ harness: "claude", selected: "builtin:pi", userDefault: "builtin:pi", profiles }),
  ).toBe("builtin:claude");
  // No built-in offered, and a profile with a problem is passed over.
  expect(profileForSession({ harness: "opencode", selected: "", userDefault: "builtin:pi", profiles })).toBe(
    "workspace:oc",
  );
  expect(
    profileForSession({ harness: "antigravity", selected: "", userDefault: "builtin:pi", profiles }),
  ).toBe(undefined);
});

test("a session without a title still has a line", () => {
  expect(sessionTitle({ title: "Fix the dialog" })).toBe("Fix the dialog");
  expect(sessionTitle({ title: "  " })).toBe("Untitled session");
  expect(sessionTitle({})).toBe("Untitled session");
});

test("a session is open in the window whose pane has it, by harness and id", () => {
  const window = (
    id: string,
    label: string,
    agentSessions?: TerminalWindow["agentSessions"],
  ): TerminalWindow => ({
    index: 0,
    id,
    label,
    detail: "",
    attention: false,
    active: false,
    activity: false,
    panes: [id],
    activePane: id,
    ...(agentSessions === undefined ? {} : { agentSessions }),
  });
  const split = window("w-2", "Fix the dialog", [
    { pane: "w-2", harness: "pi", sessionId: "p-1" },
    { pane: "w-2b", harness: "claude", sessionId: "c-1" },
  ]);
  const windows = [window("w-1", "shell"), split];
  const open = openSessionIn({ harness: "claude", sessionId: "c-1" }, windows);
  expect(open).toEqual({ window: split, pane: "w-2b" });
  expect(openSessionIn({ harness: "opencode", sessionId: "c-1" }, windows)).toBeUndefined();
  expect(openSessionIn({ harness: "claude", sessionId: "c-2" }, windows)).toBeUndefined();

  // A window named after the session is not named twice.
  expect(openMark({ title: "Fix the dialog" }, open!)).toBe("open in a window");
  expect(openMark({ title: "Another title" }, open!)).toBe("open in Fix the dialog");
});
