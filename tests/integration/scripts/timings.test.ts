import { test, expect } from "bun:test";
import { formatTimings, mergeTimings, parseTimings } from "../../../scripts/timings.ts";

/**
 * CI merges every job's recording onto the previous timings, and `bun run timings` does the same
 * locally. These pin what a merge keeps, so a stale or broken file degrades to "no time" (the
 * median, for `--shard`) rather than to a crash or a lost file.
 */

test("a recording overrides the base for what it measured and keeps the rest", () => {
  const merged = mergeTimings({ a: 100, b: 50 }, [{ b: 70, c: 5 }], () => true);
  expect(merged).toEqual({ a: 100, b: 70, c: 5 });
});

test("a later recording wins over an earlier one for the same file", () => {
  expect(mergeTimings({}, [{ a: 1 }, { a: 2 }], () => true)).toEqual({ a: 2 });
});

test("files that are no longer test files are dropped", () => {
  const merged = mergeTimings({ gone: 10, kept: 20 }, [{ "also-gone": 5 }], (file) => file === "kept");
  expect(merged).toEqual({ kept: 20 });
});

test("an unreadable file is empty, and only positive finite times are times", () => {
  expect(parseTimings("")).toEqual({});
  expect(parseTimings("not json")).toEqual({});
  expect(parseTimings("[]")).toEqual({});
  expect(parseTimings('{"files": [1]}')).toEqual({});
  expect(parseTimings('{"version": 1, "files": {"a": 3, "b": 0, "c": -1, "d": "4", "e": null}}')).toEqual({
    a: 3,
  });
});

test("the file is written slowest first, whole milliseconds, and reads back the same", () => {
  const text = formatTimings({ b: 10.4, a: 10, c: 900.6 });
  expect(Object.keys(JSON.parse(text).files)).toEqual(["c", "a", "b"]);
  expect(parseTimings(text)).toEqual({ c: 901, a: 10, b: 10 });
  expect(text.endsWith("}\n")).toBe(true);
});
