import { expect, test } from "bun:test";

import { makeLastSaid } from "../src/capabilities/watch.ts";

const NONE = "no windows";
const ONE = "one window";

test("a look is news when it differs from the last one, and after the event was forgotten", () => {
  const said = makeLastSaid();
  expect(said.look("windows")(NONE)).toBe(true);
  expect(said.look("windows")(NONE)).toBe(false);
  expect(said.look("windows")(ONE)).toBe(true);
  // Another event's state is its own.
  expect(said.look("changes")(ONE)).toBe(true);
  said.forget("windows");
  expect(said.look("windows")(ONE)).toBe(true);
  expect(said.look("changes")(ONE)).toBe(false);
});

/** A window opened and announced while a look was reading, whose shell exits before the next look:
 * the pages heard of it from the announcement, and kept its tab for ever when no look said more. */
test("a look that was reading during an announcement does not silence the next one", () => {
  const said = makeLastSaid();
  said.look("windows")(NONE);
  const reading = said.look("windows");
  said.forget("windows");
  expect(reading(NONE)).toBe(false);
  expect(said.look("windows")(NONE)).toBe(true);
});

test("a watcher that starts again says what it finds", () => {
  const said = makeLastSaid();
  said.look("windows")(NONE);
  const reading = said.look("windows");
  said.clear();
  expect(reading(ONE)).toBe(false);
  expect(said.look("windows")(NONE)).toBe(true);
});
