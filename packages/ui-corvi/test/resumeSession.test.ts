import { expect, test } from "bun:test";
import { profileForSession, sessionTitle } from "../src/terminals/client/resumeSession.ts";

const profiles = [
  { key: "builtin:pi", harness: "pi" },
  { key: "builtin:claude", harness: "claude" },
  { key: "global:opus", harness: "claude" },
  { key: "global:broken", harness: "opencode", problem: "no base" },
  { key: "global:oc", harness: "opencode" },
] as const;

test("a session is resumed with the user's choice when it runs the session's harness", () => {
  expect(
    profileForSession({ harness: "claude", selected: "global:opus", userDefault: "builtin:pi", profiles }),
  ).toBe("global:opus");
  // "" is the change default, kept when the default runs the harness.
  expect(profileForSession({ harness: "pi", selected: "", userDefault: "builtin:pi", profiles })).toBe("");
});

test("otherwise the change default, then the harness's built-in, then any usable profile of it", () => {
  expect(
    profileForSession({ harness: "claude", selected: "builtin:pi", userDefault: "global:opus", profiles }),
  ).toBe("");
  expect(
    profileForSession({ harness: "claude", selected: "builtin:pi", userDefault: "builtin:pi", profiles }),
  ).toBe("builtin:claude");
  // No built-in offered, and a profile with a problem is passed over.
  expect(profileForSession({ harness: "opencode", selected: "", userDefault: "builtin:pi", profiles })).toBe(
    "global:oc",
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
