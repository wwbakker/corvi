import { expect, test } from "bun:test";

import { offMark, offeredHarnessProfiles } from "../src/harnesses/offered.ts";

test("a selector leaves out profiles turned off or whose harness cannot run, unless one is selected", () => {
  const profiles = [
    { key: "a" },
    { key: "off", enabled: false as const },
    { key: "missing", unavailable: "not installed" },
  ];
  expect(offeredHarnessProfiles(profiles).map((one) => one.key)).toEqual(["a"]);
  expect(offeredHarnessProfiles(profiles, "missing").map((one) => one.key)).toEqual(["a", "missing"]);
  expect(profiles.map(offMark)).toEqual(["", " (off)", " — not installed"]);
  // Both at once: neither hides the other.
  expect(offMark({ enabled: false, unavailable: "turned off" })).toBe(" (off) — turned off");
});

test("a built-in the workspace's copy hides is offered only where it is already chosen, and says so", () => {
  const listed = [{ key: "workspace:pi" }, { key: "builtin:pi", hidden: true }] as const;
  expect(offeredHarnessProfiles(listed).map((one) => one.key)).toEqual(["workspace:pi"]);
  expect(offeredHarnessProfiles(listed, "builtin:pi")).toHaveLength(2);
  expect(offMark(listed[1])).toBe(" (hidden by the workspace's copy)");
});
