import { expect, test } from "bun:test";
import type { Extension } from "@codemirror/state";
import type { DeletionAssessment, LostPath } from "@corvi/contracts/files";

import { fencedCodeLanguages, languageForFile, markdownSource } from "../src/editor/client/languages.ts";
import { holdsChange, letterOf } from "../src/integrations/review/ChangeFiles.tsx";
import { deletionSummary, severalSummary } from "../src/integrations/review/DeleteDialog.tsx";
import { documentKey, forgetChange, openFoldersOf, seeOpenFolders } from "../src/app-root/remember.ts";
import {
  goneWith,
  isShelfFile,
  isStoreRecord,
  movedPath,
  rootOf,
} from "../src/integrations/review/treePaths.ts";
import { nameSelection } from "../src/integrations/review/NameField.tsx";
import { fuzzyMatch, rankPaths } from "../src/integrations/review/quickOpen.ts";
import { inBatches } from "../src/integrations/review/FocusPane.tsx";
import { bytesOf } from "../src/integrations/review/FileViewer.tsx";

/**
 * The Files tab's file browser, without a renderer: which grammar a file opens with, which
 * folders show that something below them changed, the letter a changed file carries, and the
 * root a file of the tab is in.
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
  seeOpenFolders(tree, new Set(["src"]));
  expect([...openFoldersOf(tree)]).toEqual(["src"]);
  forgetChange(change);
  expect(openFoldersOf(tree).size).toBe(0);
});

test("the change folder's own records open read-only; the rest of it is editable", () => {
  expect(isStoreRecord("change.json")).toBe(true);
  expect(isStoreRecord("operations.json")).toBe(true);
  // The shelves are the Shelves list's: read-only in the editor too.
  expect(isShelfFile("shelves/api/kept.patch")).toBe(true);
  expect(isShelfFile("notes/shelves.md")).toBe(false);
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

test("quick open matches a query's characters in order, case ignored", () => {
  expect(fuzzyMatch("rvfl", "apps/server/src/integrations/review/files.ts")).toBeDefined();
  expect(fuzzyMatch("MAIN", "src/main.ts")?.positions).toEqual([4, 5, 6, 7]);
  expect(fuzzyMatch("ts main", "src/main.ts")).toBeUndefined();
  expect(fuzzyMatch("xyz", "src/main.ts")).toBeUndefined();
  // An empty query picks everything.
  expect(fuzzyMatch("", "anything")).toBeDefined();
});

test("quick open ranks the file's own name, word starts and runs above stray letters", () => {
  const paths = [
    "docs/manual/integrations.md",
    "packages/ui-corvi/src/integrations/review/FileTree.tsx",
    "packages/ui-corvi/test/fileBrowser.test.ts",
    "src/fit.ts",
  ].map((path) => ({ path }));
  const best = (query: string): string | undefined => rankPaths(query, paths, 10)[0]?.path;
  expect(best("filetree")).toBe("packages/ui-corvi/src/integrations/review/FileTree.tsx");
  expect(best("ft")).toBe("packages/ui-corvi/src/integrations/review/FileTree.tsx");
  expect(best("fit")).toBe("src/fit.ts");
  expect(best("integ")).toBe("docs/manual/integrations.md");
  expect(rankPaths("", paths, 2).map((one) => one.path)).toEqual([
    "src/fit.ts",
    "docs/manual/integrations.md",
  ]);
  expect(rankPaths("zzz", paths, 10)).toEqual([]);
});

test("a file of the tab is in the change's folder, or in the checkout of its repository", () => {
  expect(rootOf("PROJ-1", undefined)).toEqual({ _tag: "change", change: "PROJ-1" });
  expect(rootOf("PROJ-1", "/repos/api")).toEqual({ _tag: "checkout", change: "PROJ-1", repo: "/repos/api" });
});

test("a renamed folder takes the paths inside it along, and nothing else", () => {
  expect(movedPath("src", "src", "lib")).toBe("lib");
  expect(movedPath("src/deep/a.ts", "src", "lib")).toBe("lib/deep/a.ts");
  expect(movedPath("srcx/a.ts", "src", "lib")).toBe("srcx/a.ts");
  expect(movedPath("other/src/a.ts", "src", "lib")).toBe("other/src/a.ts");
});

test("a rename starts with the last name selected, without its extension", () => {
  expect(nameSelection("src/util.ts")).toEqual({ start: 4, end: 8 });
  expect(nameSelection("src/deep")).toEqual({ start: 4, end: 8 });
  expect(nameSelection(".gitignore")).toEqual({ start: 0, end: 10 });
  expect(nameSelection("archive.tar.gz")).toEqual({ start: 0, end: 11 });
});

test("what is deleted takes what is inside it, not what only starts with its name", () => {
  expect(goneWith("src", "src")).toBe(true);
  expect(goneWith("src/deep/a.ts", "src")).toBe(true);
  expect(goneWith("src2/a.ts", "src")).toBe(false);
  expect(goneWith("", "src")).toBe(false);
});

test("a delete's question says whether it can be undone, and why not", () => {
  const folder = { file: "src", kind: "folder", files: 3, lost: [], lostCount: 0, revision: "r" } as const;
  const file = { ...folder, file: "a.ts", kind: "file", files: 1 } as const;
  expect(deletionSummary(folder, true)).toBe(
    "The folder and the 3 files in it are deleted. Git has it all, so it can be restored.",
  );
  expect(deletionSummary({ ...folder, files: 0 }, false)).toBe("The folder is empty.");
  expect(deletionSummary(file, true)).toBe("Git has it all, so it can be restored.");
  const lost = (reason: LostPath["reason"]): Pick<DeletionAssessment, "lost" | "lostCount"> => ({
    lost: [{ path: "a.ts", reason }],
    lostCount: 1,
  });
  expect(deletionSummary({ ...folder, ...lost("modified") }, true)).toMatch(/Git cannot bring these back:$/);
  expect(deletionSummary({ ...file, ...lost("modified") }, true)).toMatch(/unstaged edits/);
  expect(deletionSummary({ ...file, ...lost("untracked") }, true)).toMatch(
    /untracked: this cannot be undone/,
  );
  expect(deletionSummary({ ...file, ...lost("ignored") }, true)).toMatch(/ignored by git: this cannot/);
  expect(deletionSummary({ ...file, ...lost("not-in-git") }, false)).toMatch(/not in git: this cannot/);
});

test("several entries deleted at once are asked about together, counted across them", () => {
  const folder = { file: "src", kind: "folder", files: 3, lost: [], lostCount: 0, revision: "r" } as const;
  const file = { ...folder, file: "a.ts", kind: "file", files: 1 } as const;
  expect(severalSummary([folder, file], true)).toBe(
    "2 entries and the 4 files in them are deleted. Git has it all, so it can be restored.",
  );
  const losing = { ...file, lost: [{ path: "a.ts", reason: "untracked" as const }], lostCount: 1 };
  expect(severalSummary([folder, losing], true)).toBe(
    "2 entries and the 4 files in them are deleted. Git cannot bring these back:",
  );
  expect(severalSummary([folder, losing], false)).toMatch(
    /The change folder is not in git: this cannot be undone\.$/,
  );
});
