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
  "files/commit_form.blood",
  "files/delete_form.blood",
  "files/shelve_form.blood",
  "files/file_form.blood",
  "files/file_search.blood",
  "changes/asking.blood",
  "changes/idea_form.blood",
  "changes/tracking.blood",
  "backlog/new_entry_form.blood",
  "backlog/opened_entry.blood",
  "configuration/moving.blood",
  "configuration/skills_form.blood",
  "pages/deploy_form.blood",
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

/** Blood hears `on_input` for what was drawn last. Right after a container opens that is nothing, and then it does nothing and says nothing. */
test("nothing listens with on_input before the first part of a container", () => {
  const root = join(import.meta.dir, "..");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) =>
    /(^|\/)src\/.*\.blood$/.test(path),
  );
  const indent = (line: string): number => line.length - line.trimStart().length;
  // These draw nothing, and neither does what closes one that is on more lines.
  const quiet = /^\s*(\/\/|let |\w+\.(on_\w+|key|cursor|describe|style)\b|[)}\]]+$)/;
  const deaf = files.flatMap((path) => {
    const lines = readFileSync(join(root, path), "utf8").split("\n");
    return lines.flatMap((line, at) => {
      if (!/\b\w+\.on_input(_masked)?\b/.test(line) || /^\s*\/\//.test(line)) return [];
      // Outwards, past each `if` it is in, to what was drawn before it or to the container it is in.
      let inside = indent(line);
      for (let i = at - 1; i >= 0; i--) {
        const one = lines[i] ?? "";
        if (one.trim() === "" || indent(one) > inside) continue;
        if (indent(one) === inside) {
          if (!quiet.test(one)) return [];
          continue;
        }
        if (/\{ mut \w+(, \w+)* =>$/.test(one)) return [`${path}:${at + 1}`];
        if (!/^\s*(if|\} else) /.test(one)) return [];
        inside = indent(one);
      }
      return [];
    });
  });
  expect(deaf).toEqual([]);
});
