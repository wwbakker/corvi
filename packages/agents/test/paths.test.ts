import { expect, test } from "bun:test";

import { isWithin, normalizePath } from "../src/paths.ts";

test("a path is within a directory by its components, not by its spelling", () => {
  expect(isWithin("/a/b", "/a/b")).toBe(true);
  expect(isWithin("/a/b", "/a/b/c")).toBe(true);
  expect(isWithin("/a/b/", "/a/b/c")).toBe(true);
  expect(isWithin("/a/b", "/a/bc")).toBe(false);
  expect(isWithin("/a/b", "/a/b/../c")).toBe(false);
  expect(isWithin("/a/b", "/a/./b//c")).toBe(true);
  expect(isWithin("/", "/anything")).toBe(true);
});

test("a session recorded on Windows separates with backslashes", () => {
  expect(isWithin("C:\\Users\\me\\corvi", "C:\\Users\\me\\corvi\\changes\\x")).toBe(true);
  expect(isWithin("C:\\Users\\me\\corvi", "C:\\Users\\me\\corvi-old")).toBe(false);
});

test("normalizing keeps the .. a relative path cannot apply", () => {
  expect(normalizePath("/a/../../b")).toBe("/b");
  expect(normalizePath("../a/./b/..")).toBe("../a");
  expect(normalizePath("")).toBe(".");
});
