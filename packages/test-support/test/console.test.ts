import { expect, test } from "bun:test";

import { captureErrors } from "../src/node/console.ts";

test("captured errors are one line per call, and the console is put back after a failure", () => {
  const original = console.error;
  let lines: readonly string[] = [];
  const failing = (): void => {
    using errors = captureErrors();
    lines = errors.lines;
    console.error("could not read:", new Error("gone"));
    console.error("plain", 2);
    throw new Error("the test failed");
  };
  expect(failing).toThrow("the test failed");
  expect(console.error).toBe(original);
  expect(lines).toEqual(["could not read: Error: gone", "plain 2"]);
});
