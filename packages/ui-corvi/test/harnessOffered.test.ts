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
