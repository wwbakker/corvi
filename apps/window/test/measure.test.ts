import { expect, test } from "bun:test";
import { spawn } from "node:child_process";

import { ended } from "../src/desktop.ts";
import { type Look, middleOf, settledAt } from "../src/settling.ts";

/** A picture of a thousand points, of which the first `bright` are white. */
const withBright = (bright: number): Uint8Array => new Uint8Array(3000).fill(255, 0, bright * 3);

const EMPTY = withBright(0);

/** A picture each 100 ms, the first after 100. */
const looks = (...bright: readonly number[]): readonly Look[] =>
  bright.map((points, at) => ({ ms: (at + 1) * 100, picture: withBright(points) }));

const still = (bright: number, times: number): readonly number[] => Array<number>(times).fill(bright);

test("a window is there from the first picture after which it stays the same", () => {
  expect(settledAt(EMPTY, looks(0, 0, 300, 700, ...still(900, 11)))).toEqual({ ms: 500 });
});

test("a picture that is like the last one does not count when another came after it", () => {
  expect(settledAt(EMPTY, looks(0, 900, 300, ...still(900, 11)))).toEqual({ ms: 400 });
});

test("a few points may change, such as a cursor that blinks", () => {
  expect(settledAt(EMPTY, looks(0, 900, 903, 900, 903, ...still(900, 8)))).toEqual({ ms: 200 });
  expect(settledAt(EMPTY, looks(0, 900, 904, ...still(900, 11)))).toEqual({ ms: 400 });
});

test("a window that did not come, or still changes at the end, has no time", () => {
  expect(settledAt(EMPTY, [])).toEqual({ why: "no picture was taken" });
  expect(settledAt(EMPTY, looks(...still(0, 20)))).toEqual({ why: "no window was shown" });
  expect(settledAt(EMPTY, looks(...still(300, 20), ...still(900, 10)))).toEqual({
    why: "the window still changed when it was last looked at",
  });
});

test("one slow start does not change the middle", () => {
  expect(middleOf([330, 2161, 320, 340, 325])).toBe(330);
});

test("a program that could not be started is not waited for", async () => {
  const child = spawn("/nowhere/a-program", []);
  await new Promise((failed) => child.once("error", failed));
  await ended(child);
  expect(child.pid).toBeUndefined();
}, 45_000);
