import { expect, test } from "bun:test";

import { cronOf, timingOf, timingText } from "../src/projects/timing.ts";

/** The pickers over a cron expression: what they can say reads back the same, the rest stays as typed. */

test("an expression the pickers can say goes there and back", () => {
  for (const [cron, text] of [
    ["0 9 * * *", "Every day at 09:00"],
    ["5 18 * * 1-5", "Every weekday at 18:05"],
    ["30 8 * * 2", "Every Tuesday at 08:30"],
    ["0 0 15 * *", "Day 15 of every month at 00:00"],
  ] as const) {
    expect(timingText(cron)).toBe(text);
    expect(cronOf(timingOf(cron))).toBe(cron);
  }
  // Both 0 and 7 are Sunday.
  expect(timingText("0 9 * * 7")).toBe("Every Sunday at 09:00");
});

test("any other expression is kept as it is", () => {
  for (const cron of [
    "*/10 8 * * 2",
    "0 9 1 * 1",
    "0 9 * 6 *",
    "0 25 * * *",
    "0 9 * * MON",
    "0 9 0 * *",
    "0 9 32 * *",
  ]) {
    expect(timingOf(cron).repeat).toBe("cron");
    expect(cronOf(timingOf(cron))).toBe(cron);
    expect(timingText(cron)).toBe(cron);
  }
});
