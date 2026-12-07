import { expect, test } from "bun:test";
import type { Extension } from "@codemirror/state";

import { fencedCodeLanguages, languageForFile, markdownSource } from "../src/editor/client/languages.ts";
import { documentKey, forgetChange, openFoldersOf, seeOpenFolders } from "../src/app-root/remember.ts";
import { holdsChange } from "../src/integrations/review/FileTree.tsx";
import { inBatches, isStoreRecord } from "../src/integrations/review/FocusPane.tsx";
import { letterOf } from "../src/integrations/review/LocalPane.tsx";
import { bytesOf } from "../src/integrations/review/FileViewer.tsx";

/**
 * The Changes tab's file browser, without a renderer: which grammar a file opens with, which
 * folders show that something below them changed, the letter a changed file carries, and the
 * open folders remembered with — and forgotten with — the change.
 */

const support = (name: string): Extension => {
  const found = fencedCodeLanguages.find((language) => language.name === name)?.support;
  if (found === undefined) throw new Error(`${name} is not bundled`);
  return found;
};

test("a file opens with the bundled grammar its extension names, and plain otherwise", () => {
  expect(languageForFile("src/main.ts")).toBe(support("typescript"));
  expect(languageForFile("App.TSX")).toBe(support("typescript"));
  expect(languageForFile("build.gradle.kts")).toBe(support("kotlin"));
  expect(languageForFile("deploy.sh")).toBe(support("bash"));
  expect(languageForFile("config.yml")).toBe(support("yaml"));
  expect(languageForFile("PLAN.md")).toBe(markdownSource);
  // Nothing bundled for it, or no extension at all: plain text rather than a new grammar.
  expect(languageForFile("main.rs")).toEqual([]);
  expect(languageForFile("Makefile")).toEqual([]);
  expect(languageForFile(".gitignore")).toEqual([]);
  expect(languageForFile("src/.ts")).toEqual([]);
  expect(languageForFile("docs.v2/notes")).toEqual([]);
});

test("a folder shows a change only when a changed file is somewhere below it", () => {
  const changed = new Map([
    ["src/deep/a.ts", "M"],
    ["README.md", "?"],
  ]);
  expect(holdsChange("src", changed)).toBe(true);
  expect(holdsChange("src/deep", changed)).toBe(true);
  expect(holdsChange("sr", changed)).toBe(false);
  expect(holdsChange("docs", changed)).toBe(false);
});

test("a changed file carries the working tree's letter, else the index's", () => {
  const file = { path: "a", staged: false, unstaged: false, untracked: false };
  expect(letterOf({ ...file, index: "?", worktree: "?", untracked: true })).toBe("?");
  expect(letterOf({ ...file, index: "M", worktree: "." })).toBe("M");
  expect(letterOf({ ...file, index: "A", worktree: "D" })).toBe("D");
});

test("sizes read the way people say them", () => {
  expect(bytesOf(5)).toBe("5 B");
  expect(bytesOf(2048)).toBe("2.0 KB");
  expect(bytesOf(3 * 1024 * 1024)).toBe("3.0 MB");
});

test("a tree's open folders are remembered with the change and forgotten with it", () => {
  // Keyed the way the page keys a change, `changeKey(source, id)`: what `forgetChange` is given.
  const change = "\nPROJ-TREE";
  const tree = documentKey("tree:/repos/corvi", change);
  seeOpenFolders(tree, new Set(["", "src"]));
  expect([...openFoldersOf(tree)]).toEqual(["", "src"]);
  forgetChange(change);
  expect(openFoldersOf(tree).size).toBe(0);
});

test("the change folder's own records open read-only; the rest of it is editable", () => {
  expect(isStoreRecord("change.json")).toBe(true);
  expect(isStoreRecord("operations.json")).toBe(true);
  expect(isStoreRecord("PLAN.md")).toBe(false);
  expect(isStoreRecord("workflow.yaml")).toBe(false);
  expect(isStoreRecord("extensions/notes/data.json")).toBe(false);
});

test("a repository's diffs are asked for a few at a time, and come back in order", async () => {
  let running = 0;
  let most = 0;
  const answers = await inBatches([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 10 - n));
    running -= 1;
    return n * 10;
  });
  expect(answers).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90]);
  expect(most).toBe(4);
});
