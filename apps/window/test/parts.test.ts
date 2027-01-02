import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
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
  "files/file_form.blood",
  "changes/asking.blood",
  "changes/idea_form.blood",
  "changes/tracking.blood",
  "feedback/triage.blood",
  "configuration/moving.blood",
  "pages/project_form.blood",
  "pages/schedule_form.blood",
  "terminal/terminal_form.blood",
  "window/filled_in.blood",
  "window/name_form.blood",
];

test.each(PARTS)("%s does not know the window", (part) => {
  const text = readFileSync(join(import.meta.dir, "../app/src", part), "utf8");
  const code = text.split("\n").filter((line) => !line.trimStart().startsWith("//"));
  expect(code.filter((line) => /\bModel\b/.test(line))).toEqual([]);
});

/** What a dialog keeps is gone with it because opening and closing one each put a whole new state in place, which nobody else may do. */
test("only one file opens and closes a dialog", () => {
  const source = join(import.meta.dir, "../app/src");
  const files = readdirSync(source, { recursive: true, encoding: "utf8" }).filter((path) =>
    path.endsWith(".blood"),
  );
  const putting = files.filter((path) =>
    /\.over(\.(dialog|turn))? = /.test(readFileSync(join(source, path), "utf8")),
  );
  expect(putting).toEqual(["window/over.blood"]);
});

/** On macOS the chosen monospace font is a face of its own, so what names Blood's would not be written in it. */
test("the monospace font is the theme's", () => {
  const root = join(import.meta.dir, "..");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (path) => /(^|\/)src\/.*\.blood$/.test(path) && !path.endsWith("_tests.blood"),
  );
  const naming = files.filter((path) => readFileSync(join(root, path), "utf8").includes("ui.FACE_MONO"));
  expect(naming.sort()).toEqual(["app/src/window/model.blood", "theme/src/theme.blood"]);
});
