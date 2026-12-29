import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Parts of the window's package that keep their own state and do not know the window. Blood holds a package
 * to that, but not a file, so a use of the window's `Model` in one of them fails here.
 */
const PARTS = [
  "files/tree.blood",
  "files/disk.blood",
  "files/git.blood",
  "files/placing.blood",
  "feedback/triage.blood",
  "configuration/moving.blood",
];

test.each(PARTS)("%s does not know the window", (part) => {
  const text = readFileSync(join(import.meta.dir, "../app/src", part), "utf8");
  const code = text.split("\n").filter((line) => !line.trimStart().startsWith("//"));
  expect(code.filter((line) => /\bModel\b/.test(line))).toEqual([]);
});
