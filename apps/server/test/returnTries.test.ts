import { expect, test } from "bun:test";

import { pauseAfter, returnTries } from "../src/workers/server/returnTries.ts";

/** When a change whose return from a worker failed is tried again. */

test("the pause doubles with each failure, up to a minute", () => {
  expect([1, 2, 3, 4, 5, 6, 40].map(pauseAfter)).toEqual([
    3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000,
  ]);
});

test("a change that failed waits its pause, and starts over once it came back or its worker did", () => {
  let now = 0;
  const tries = returnTries(() => now);
  const connection = {};
  expect(tries.due("A", connection)).toBe(true);
  tries.failed("A", connection);
  expect(tries.due("A", connection)).toBe(false);
  // Another change does not wait for this one.
  expect(tries.due("B", connection)).toBe(true);
  now = 3_000;
  expect(tries.due("A", connection)).toBe(true);
  tries.failed("A", connection);
  now = 8_999;
  expect(tries.due("A", connection)).toBe(false);
  now = 9_000;
  expect(tries.due("A", connection)).toBe(true);

  // The worker connected again: tried at once, and a failure is a first one.
  tries.failed("A", connection);
  const again = {};
  expect(tries.due("A", again)).toBe(true);
  tries.failed("A", again);
  now += 3_000;
  expect(tries.due("A", again)).toBe(true);

  tries.failed("A", again);
  tries.forget("A");
  expect(tries.due("A", again)).toBe(true);
});
